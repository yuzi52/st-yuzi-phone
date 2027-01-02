const {
    assert,
    importModule,
    importFresh,
    readSource,
    flushMicrotasks,
    withGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

function loadSqlite() {
    try {
        return require('node:sqlite');
    } catch {
        return null;
    }
}

class SchedulerClock {
    constructor() {
        this.now = 0;
        this.next = 1;
        this.tasks = new Map();
    }
    setTimeout(fn, delay) {
        const id = this.next++;
        this.tasks.set(id, { at: this.now + Number(delay || 0), fn });
        return id;
    }
    clearTimeout(id) {
        this.tasks.delete(id);
    }
    async tick(ms) {
        const target = this.now + ms;
        for (;;) {
            const due = [...this.tasks]
                .filter(([, task]) => task.at <= target)
                .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
            if (!due) break;
            this.now = due[1].at;
            this.tasks.delete(due[0]);
            due[1].fn();
            await flushMicrotasks(60);
        }
        this.now = target;
        await flushMicrotasks(60);
    }
    delays() {
        return [...this.tasks.values()].map((t) => t.at - this.now).sort((a, b) => a - b);
    }
}

function okSignature({ source = 'source-a', input = 'input-a', pending = 0 } = {}) {
    return {
        ok: true,
        rows: [{ source_signature: source, input_signature: input, invalid_count: 0, invalid_row_ids: '', pending_update_count: pending }],
    };
}

function createSchedulerHarness(mod, kind, options = {}) {
    const clock = new SchedulerClock();
    const updateSubscribers = new Set();
    const fillStartSubscribers = new Set();
    const warnings = [];
    const state = { availabilityCalls: 0, queryCalls: 0, signatureCalls: 0, mutationCalls: 0, concurrent: 0, maxConcurrent: 0 };
    let availability = async () => ({ ok: true });
    let query = async () => okSignature();
    let mutation = async () => ({ ok: true });

    const wrap = (name, getter) => async (...args) => {
        state[`${name}Calls`] += 1;
        if (name === 'query') state.signatureCalls += 1;
        state.concurrent += 1;
        state.maxConcurrent = Math.max(state.maxConcurrent, state.concurrent);
        try {
            return await getter()(...args);
        } finally {
            state.concurrent -= 1;
        }
    };

    mod.__test__setDeps({
        setTimeout: clock.setTimeout.bind(clock),
        clearTimeout: clock.clearTimeout.bind(clock),
        subscribeUpdate: options.subscribeUpdate || ((fn) => { updateSubscribers.add(fn); return () => updateSubscribers.delete(fn); }),
        subscribeFillStart: options.subscribeFillStart || ((fn) => { fillStartSubscribers.add(fn); return () => fillStartSubscribers.delete(fn); }),
        getTableAvailability: async () => ({ status: 'present' }),
        queryTableRows: wrap('availability', () => availability),
        query: wrap('query', () => query),
        mutation: wrap('mutation', () => mutation),
        logger: { warn: (entry) => warnings.push(entry) },
    });

    return {
        clock,
        state,
        warnings,
        notifyUpdate(count = 1) { for (let i = 0; i < count; i += 1) updateSubscribers.forEach((fn) => fn()); },
        notifyFillStart(count = 1) { for (let i = 0; i < count; i += 1) fillStartSubscribers.forEach((fn) => fn()); },
        updateSubscriberCount: () => updateSubscribers.size,
        fillStartSubscriberCount: () => fillStartSubscribers.size,
        setAvailability: (fn) => { availability = fn; },
        setQuery: (fn) => { query = fn; },
        setMutation: (fn) => { mutation = fn; },
        start: kind === 'small' ? mod.startSmallCalendarDerivedFieldsInjection : mod.startChronicleTodayRelationInjection,
        stop: kind === 'small' ? mod.stopSmallCalendarDerivedFieldsInjection : mod.stopChronicleTodayRelationInjection,
        getState: mod.__test__getState,
        reset: mod.__test__reset,
    };
}

async function runSchedulerSuiteForAdapter(mod, kind) {
    // 1. Runtime availability waits silently at 1000ms without probe or warnings, then recovers
    let h = createSchedulerHarness(mod, kind);
    try {
        h.setAvailability(async () => ({ ok: false, code: 'runtime_not_ready', message: 'booting' }));
        h.start();
        assert.deepEqual(h.clock.delays(), [600]);
        await h.clock.tick(600);
        assert.equal(h.state.availabilityCalls, 1);
        assert.deepEqual(h.clock.delays(), [1000]);
        assert.equal(h.getState().hasAvailabilityTimer, true);
        assert.equal(Object.hasOwn(h.getState(), 'hasProbeTimer'), false);
        assert.equal(h.warnings.length, 0);
        h.notifyUpdate(1000);
        assert.deepEqual(h.clock.delays(), [1000]);
        await h.clock.tick(1000);
        assert.equal(h.state.availabilityCalls, 2);
        assert.equal(h.state.queryCalls, 0);
        assert.equal(h.state.mutationCalls, 0);
        assert.equal(h.warnings.length, 0);
        h.setAvailability(async () => ({ ok: true }));
        await h.clock.tick(1000);
        assert.equal(h.state.queryCalls, 1);
        assert.equal(h.clock.tasks.size, 0);
        assert.equal(h.warnings.some((e) => String(e?.action || '').includes('probe')), false);
    } finally { h.stop(); h.reset(); }

    // 2. Query retries are finite (1000 -> 2000 -> 5000 -> stop) & warn once
    h = createSchedulerHarness(mod, kind);
    try {
        h.setAvailability(async () => ({ ok: false, code: 'timeout', message: 'timeout' }));
        h.start();
        await h.clock.tick(600);
        for (const delay of [1000, 2000, 5000]) {
            assert.deepEqual(h.clock.delays(), [delay]);
            await h.clock.tick(delay);
        }
        assert.equal(h.clock.tasks.size, 0);
        assert.equal(h.state.availabilityCalls, 4);
        assert.equal(h.warnings.filter((e) => e.action?.includes('context-query-failed')).length, 1);
    } finally { h.stop(); h.reset(); }

    // 3. In-flight notifications during availability / query do not preempt retry wait/backoff
    for (const stage of ['availability', 'query']) {
        h = createSchedulerHarness(mod, kind);
        try {
            const blocked = createDeferred();
            if (stage === 'availability') h.setAvailability(async () => blocked.promise);
            else h.setQuery(async () => blocked.promise);
            h.start();
            await h.clock.tick(600);
            h.notifyUpdate(1000);
            blocked.resolve(stage === 'availability'
                ? { ok: false, code: 'runtime_not_ready', message: 'booting' }
                : { ok: false, code: 'query_timeout', message: 'query unavailable' });
            await flushMicrotasks(60);
            assert.deepEqual(h.clock.delays(), [1000]);
            if (stage === 'availability') assert.equal(h.warnings.length, 0);
        } finally { h.stop(); h.reset(); }
    }

    // 4. pending_update_count=0 never mutates
    h = createSchedulerHarness(mod, kind);
    try {
        h.setQuery(async () => okSignature({ source: 'stable', input: 'stable', pending: 0 }));
        h.start();
        await h.clock.tick(600);
        h.notifyUpdate(1000);
        await h.clock.tick(600);
        assert.equal(h.state.mutationCalls, 0);
    } finally { h.stop(); h.reset(); }

    // 5. Confirmed failure / thrown mutation / late failure retry exactly once (2000ms) then open circuit; source change rearms
    h = createSchedulerHarness(mod, kind);
    try {
        let source = 'source-fail';
        h.setQuery(async () => okSignature({ source, input: `${source}-dirty`, pending: 1 }));
        h.setMutation(async () => ({ ok: false, code: 'mutation_failed', message: 'confirmed failure' }));
        h.start();
        await h.clock.tick(600);
        assert.equal(h.state.mutationCalls, 1);
        assert.deepEqual(h.clock.delays(), [2000]);
        h.notifyUpdate(1000);
        assert.deepEqual(h.clock.delays(), [2000]);
        await h.clock.tick(2000);
        assert.equal(h.state.mutationCalls, 2);
        assert.equal(h.clock.tasks.size, 0);
        assert.equal(h.getState().mutationCircuitOpen, true);
        h.notifyUpdate(1000);
        await h.clock.tick(600);
        assert.equal(h.state.mutationCalls, 2);
        assert.ok(h.warnings.some((e) => e.action?.includes('mutation-circuit-open')));

        source = 'source-b';
        h.notifyUpdate();
        await h.clock.tick(600);
        assert.equal(h.state.mutationCalls, 3);
        assert.equal(h.getState().mutationSourceSignature, 'source-b');
    } finally { h.stop(); h.reset(); }

    // 6. Confirmed success does NOT rearm same-source mutation budget
    h = createSchedulerHarness(mod, kind);
    try {
        let dirty = true;
        let rev = 1;
        h.setQuery(async () => okSignature({ source: 'stable-source', input: `rev-${rev}-${dirty ? 'd' : 'c'}`, pending: dirty ? 1 : 0 }));
        h.setMutation(async () => { dirty = false; return { ok: true }; });
        h.start();
        await h.clock.tick(600);
        assert.equal(h.state.mutationCalls, 1);
        assert.equal(h.getState().mutationAttempts, 1);
        rev += 1; dirty = true; h.notifyUpdate(); await h.clock.tick(600);
        assert.equal(h.state.mutationCalls, 2);
        assert.equal(h.getState().mutationAttempts, 2);
        rev += 1; dirty = true; h.notifyUpdate(1000); await h.clock.tick(600);
        assert.equal(h.state.mutationCalls, 2);
        assert.equal(h.getState().mutationCircuitOpen, true);
    } finally { h.stop(); h.reset(); }

    // 7. Thrown mutation & late rejected mutation use finite 2-attempt budget
    h = createSchedulerHarness(mod, kind);
    try {
        h.setQuery(async () => okSignature({ source: 'throw-source', input: 'dirty', pending: 1 }));
        h.setMutation(async () => { throw new Error('mutation exploded'); });
        h.start();
        await h.clock.tick(600);
        assert.deepEqual(h.clock.delays(), [2000]);
        await h.clock.tick(2000);
        assert.equal(h.state.mutationCalls, 2);
        assert.equal(h.getState().mutationCircuitOpen, true);
        assert.equal(h.clock.tasks.size, 0);
    } finally { h.stop(); h.reset(); }

    h = createSchedulerHarness(mod, kind);
    try {
        const blocked = createDeferred();
        let first = true;
        h.setQuery(async () => okSignature({ source: 'late-fail', input: 'dirty', pending: 1 }));
        h.setMutation(async () => {
            if (first) { first = false; return blocked.promise; }
            return { ok: false, code: 'mutation_failed', message: 'second failure' };
        });
        h.start();
        await h.clock.tick(600);
        h.notifyUpdate(1000);
        assert.equal(h.state.mutationCalls, 1);
        blocked.resolve({ ok: false, code: 'mutation_rejected', message: 'late rejection' });
        await flushMicrotasks(60);
        assert.deepEqual(h.clock.delays(), [2000]);
        await h.clock.tick(2000);
        assert.equal(h.state.mutationCalls, 2);
        assert.equal(h.clock.tasks.size, 0);
    } finally { h.stop(); h.reset(); }

    // 8. Pending mutation coalesces notifications; confirmation query retries without duplicate mutation; unconfirmed caps at 2
    h = createSchedulerHarness(mod, kind);
    try {
        const blocked = createDeferred();
        let settled = false;
        let reads = 0;
        h.setQuery(async () => {
            reads += 1;
            return okSignature({ source: 'slow-source', input: settled ? 'clean' : 'dirty', pending: settled ? 0 : 1 });
        });
        h.setMutation(async () => blocked.promise);
        h.start();
        await h.clock.tick(600);
        h.notifyUpdate(1000);
        await h.clock.tick(60_000);
        assert.equal(h.state.mutationCalls, 1);
        assert.equal(h.clock.tasks.size, 0);
        settled = true;
        blocked.resolve({ ok: true });
        await flushMicrotasks(60);
        assert.equal(h.state.mutationCalls, 1);
        assert.ok(reads >= 2);
        assert.equal(h.state.maxConcurrent, 1);
    } finally { h.stop(); h.reset(); }

    h = createSchedulerHarness(mod, kind);
    try {
        let sigCalls = 0;
        h.setQuery(async () => {
            sigCalls += 1;
            if (sigCalls === 1) return okSignature({ source: 'confirm-source', input: 'dirty', pending: 1 });
            if (sigCalls <= 3) return { ok: false, code: 'query_timeout', message: 'unavailable' };
            return okSignature({ source: 'confirm-source', input: 'clean', pending: 0 });
        });
        h.setMutation(async () => ({ ok: true }));
        h.start();
        await h.clock.tick(600);
        assert.equal(h.state.mutationCalls, 1);
        assert.equal(h.getState().pendingConfirmationSourceSignature, 'confirm-source');
        assert.deepEqual(h.clock.delays(), [1000]);
        await h.clock.tick(1000);
        assert.equal(h.state.mutationCalls, 1);
        assert.deepEqual(h.clock.delays(), [2000]);
        await h.clock.tick(2000);
        assert.equal(h.state.mutationCalls, 1);
        assert.equal(h.getState().pendingConfirmationSourceSignature, null);
        assert.equal(h.clock.tasks.size, 0);
        h.notifyUpdate(1000);
        await h.clock.tick(600);
        assert.equal(h.state.mutationCalls, 1);
    } finally { h.stop(); h.reset(); }

    h = createSchedulerHarness(mod, kind);
    try {
        let sigCalls = 0;
        h.setQuery(async () => {
            sigCalls += 1;
            if (sigCalls === 2 || sigCalls === 5) return { ok: false, code: 'query_timeout', message: 'unavailable' };
            return okSignature({ source: 'unconfirmed-source', input: 'dirty', pending: 1 });
        });
        h.setMutation(async () => ({ ok: true }));
        h.start();
        await h.clock.tick(600);
        assert.equal(h.state.mutationCalls, 1);
        assert.deepEqual(h.clock.delays(), [1000]);
        await h.clock.tick(1000);
        assert.equal(h.state.mutationCalls, 1);
        assert.deepEqual(h.clock.delays(), [2000]);
        await h.clock.tick(2000);
        assert.equal(h.state.mutationCalls, 2);
        assert.deepEqual(h.clock.delays(), [2000]);
        await h.clock.tick(2000);
        assert.equal(h.state.mutationCalls, 2);
        assert.equal(h.getState().mutationCircuitOpen, true);
        assert.equal(h.clock.tasks.size, 0);
    } finally { h.stop(); h.reset(); }

    // 9. fill-start pauses & clears timers until table-update; generation isolation on stop/restart
    h = createSchedulerHarness(mod, kind);
    try {
        h.setAvailability(async () => ({ ok: false, code: 'runtime_not_ready', message: 'booting' }));
        assert.equal(h.start(), true);
        assert.equal(h.updateSubscriberCount(), 1);
        assert.equal(h.fillStartSubscriberCount(), 1);
        await h.clock.tick(600);
        h.notifyFillStart();
        assert.equal(h.getState().fillActive, true);
        assert.equal(h.clock.tasks.size, 0);
        h.setAvailability(async () => ({ ok: true }));
        await h.clock.tick(10_000);
        assert.equal(h.state.queryCalls, 0);
        h.notifyUpdate();
        assert.equal(h.getState().fillActive, false);
        assert.deepEqual(h.clock.delays(), [600]);
        await h.clock.tick(600);
        assert.equal(h.state.queryCalls, 1);
        h.stop();
        assert.equal(h.updateSubscriberCount(), 0);
        assert.equal(h.fillStartSubscriberCount(), 0);
    } finally { h.stop(); h.reset(); }

    h = createSchedulerHarness(mod, kind);
    try {
        const blocked = createDeferred();
        h.setAvailability(async () => blocked.promise);
        h.start();
        await h.clock.tick(600);
        h.stop();
        h.start();
        blocked.resolve({ ok: true });
        await flushMicrotasks(60);
        assert.equal(h.state.queryCalls, 0);
        assert.deepEqual(h.clock.delays(), [600]);
        assert.equal(h.updateSubscriberCount(), 1);
        assert.equal(h.fillStartSubscriberCount(), 1);
    } finally { h.stop(); h.reset(); }

    // 10. Subscription/disposer lifecycle rollbacks & throwing disposer resilience
    const fillThrow = createSchedulerHarness(mod, kind, { subscribeFillStart() { throw new Error('fill boom'); } });
    assert.equal(fillThrow.start(), false);
    assert.equal(fillThrow.getState().started, false);
    assert.equal(fillThrow.clock.tasks.size, 0);
    assert.ok(fillThrow.warnings.some((e) => e.action?.includes('start-failed')));
    fillThrow.reset();

    let rbFill = 0;
    const updThrow = createSchedulerHarness(mod, kind, {
        subscribeFillStart: () => () => { rbFill += 1; },
        subscribeUpdate() { throw new Error('upd boom'); },
    });
    assert.equal(updThrow.start(), false);
    assert.equal(rbFill, 1);
    assert.equal(updThrow.clock.tasks.size, 0);
    updThrow.reset();

    const invalidFill = createSchedulerHarness(mod, kind, { subscribeFillStart(cb) { cb(); return null; } });
    assert.equal(invalidFill.start(), false);
    assert.equal(invalidFill.getState().fillActive, false);
    assert.equal(invalidFill.clock.tasks.size, 0);
    invalidFill.reset();

    let rbInvalidUpd = 0;
    const invalidUpd = createSchedulerHarness(mod, kind, {
        subscribeFillStart: () => () => { rbInvalidUpd += 1; },
        subscribeUpdate(cb) { cb(); return null; },
    });
    assert.equal(invalidUpd.start(), false);
    assert.equal(rbInvalidUpd, 1);
    assert.equal(invalidUpd.getState().notificationVersion, 0);
    assert.equal(invalidUpd.clock.tasks.size, 0);
    invalidUpd.reset();

    let uDisp = 0;
    let fDisp = 0;
    const throwDisp = createSchedulerHarness(mod, kind, {
        subscribeUpdate: () => () => { uDisp += 1; throw new Error('u disp'); },
        subscribeFillStart: () => () => { fDisp += 1; throw new Error('f disp'); },
    });
    assert.equal(throwDisp.start(), true);
    assert.doesNotThrow(() => throwDisp.stop());
    assert.equal(uDisp, 1);
    assert.equal(fDisp, 1);
    assert.equal(throwDisp.getState().started, false);
    assert.equal(throwDisp.clock.tasks.size, 0);
    assert.ok(throwDisp.warnings.some((e) => e.action?.includes('stop-update-unsubscribe-failed')));
    assert.ok(throwDisp.warnings.some((e) => e.action?.includes('stop-fill-start-unsubscribe-failed')));
    throwDisp.reset();

    // 11. Queued write invalidation on stop / API switch / fill-start / fill-ended
    const { enqueueTableMutation, getPendingTableMutationCount } = await importModule('modules/phone-core/data-api/mutation-queue.js');
    const { executeSqlMutationViaApi } = await importModule('modules/phone-core/data-api/sql-repository.js');
    for (const reason of ['normal', 'stop', 'switch', 'fill', 'fill-ended']) {
        const writes = [];
        const makeApi = (name) => ({ executeSqlMutation(...args) { writes.push([name, args.length, args[2]]); return { changes: 1, errors: [] }; } });
        await withGlobals({ window: { AutoCardUpdaterAPI: makeApi('A') } }, async () => {
            const qh = createSchedulerHarness(mod, kind);
            const gate = createDeferred();
            const blocked = enqueueTableMutation('hold', () => gate.promise);
            try {
                qh.setMutation(executeSqlMutationViaApi);
                qh.setQuery(async () => okSignature({ pending: writes.length ? 0 : 1 }));
                qh.start();
                await qh.clock.tick(600);
                assert.equal(getPendingTableMutationCount(), 2);
                if (reason === 'stop' || reason === 'switch') qh.stop();
                if (reason === 'switch') globalThis.window.AutoCardUpdaterAPI = makeApi('B');
                if (reason.startsWith('fill')) qh.notifyFillStart();
                if (reason === 'fill-ended') qh.notifyUpdate();
                gate.resolve();
                await blocked;
                await flushMicrotasks(60);
                assert.deepEqual(writes, reason === 'normal' ? [['A', 3, {}]] : [], `${kind}: ${reason}`);
                if (reason.startsWith('fill')) {
                    assert.equal(qh.getState().mutationAttempts, 0);
                    if (reason === 'fill') qh.notifyUpdate();
                    await qh.clock.tick(600);
                    assert.deepEqual(writes, [['A', 3, {}]]);
                }
            } finally {
                gate.resolve();
                qh.stop();
                qh.reset();
            }
        });
    }
}

async function testDerivedFieldsSchedulerBehavior() {
    const small = await importFresh('modules/phone-core/derived-fields/small-calendar-derived-fields.js', 'df-small');
    const chronicle = await importFresh('modules/phone-core/derived-fields/chronicle-today-relation.js', 'df-chronicle');
    await runSchedulerSuiteForAdapter(small, 'small');
    await runSchedulerSuiteForAdapter(chronicle, 'chronicle');

    // Cross-service timer/state isolation
    const a = createSchedulerHarness(small, 'small');
    const b = createSchedulerHarness(chronicle, 'chronicle');
    try {
        a.start();
        b.start();
        a.notifyUpdate();
        assert.equal(a.clock.tasks.size, 1);
        assert.equal(b.clock.tasks.size, 1);
    } finally {
        a.stop(); b.stop(); a.reset(); b.reset();
    }

    // Concise guardrails replacing brittle static notification lifecycle checks
    const serviceSrc = readSource('modules/phone-core/derived-fields/derived-field-service.js');
    assert.ok(!serviceSrc.includes('do {'), '不得保留无界 do/while runner');
    for (const removed of ['probeTimer', 'deps.probe', 'hasProbeTimer', 'MUTATION_RETRY_DELAYS']) {
        assert.ok(!serviceSrc.includes(removed), `共享派生服务不得残留 ${removed}`);
    }
    for (const rel of [
        'modules/phone-core/derived-fields/small-calendar-derived-fields.js',
        'modules/phone-core/derived-fields/chronicle-today-relation.js',
    ]) {
        const src = readSource(rel);
        assert.ok(src.includes('createDerivedFieldService'), `${rel} 必须复用共享派生服务`);
        for (const dup of ['probeSqliteCapabilityViaApi', 'notificationVersion', 'scheduleDebounce', 'debounceTimer']) {
            assert.ok(!src.includes(dup), `${rel} 不得复制共享调度实现 ${dup}`);
        }
    }
}

async function testDerivedFieldsSqlExecution() {
    const sqlite = loadSqlite();
    if (!sqlite) {
        console.log('[跳过] 当前 Node 未提供 node:sqlite');
        return;
    }
    const chronicle = await importModule('modules/phone-core/derived-fields/chronicle-today-relation-sql.js');
    const calendar = await importModule('modules/phone-core/derived-fields/small-calendar-derived-fields-sql.js');
    const readRows = (db, sql) => db.prepare(sql).all().map((row) => ({ ...row }));
    const rebind = (sql, pairs) => pairs.reduce((s, [a, b]) => s.replaceAll(`FROM ${a}`, `FROM ${b}`).replaceAll(`UPDATE ${a}`, `UPDATE ${b}`), sql);

    const seedChronicle = (db, names) => db.exec(`
        CREATE TABLE ${names.anchor} (row_id INTEGER PRIMARY KEY, cur_time TEXT NOT NULL);
        CREATE TABLE ${names.chronicle} (row_id INTEGER PRIMARY KEY, time_span TEXT NOT NULL, today_relation TEXT);
        INSERT INTO ${names.anchor} (row_id, cur_time) VALUES (1, '2024-03-15 12:00');
        INSERT INTO ${names.chronicle} (row_id, time_span, today_relation) VALUES
            (1, '2024-03-15 08:00 ~ 2024-03-15 09:00', ''),
            (2, '2024-03-12 08:00 ~ 2024-03-12 09:00', ''),
            (3, '2024-03-17 08:00 ~ 2024-03-17 09:00', '旧值'),
            (4, '2024-03-14 23:45 ~ 2024-03-15 00:05', '今天');
    `);
    const seedCalendar = (db, tableName) => db.exec(`
        CREATE TABLE ${tableName} (row_id INTEGER PRIMARY KEY, date_text TEXT NOT NULL, weekday_text TEXT, month_days INTEGER);
        INSERT INTO ${tableName} (row_id, date_text, weekday_text, month_days) VALUES (1, '2024-02-29', '', 0), (2, '2024-03-01', '旧值', 0);
    `);

    const expectedChronicle = [
        { row_id: 1, today_relation: '今天' },
        { row_id: 2, today_relation: '3天前' },
        { row_id: 3, today_relation: '后天' },
        { row_id: 4, today_relation: '昨天 ~ 今天' },
    ];
    const expectedCalendar = [
        { row_id: 1, weekday_text: '星期四', month_days: 29 },
        { row_id: 2, weekday_text: '星期五', month_days: 31 },
    ];

    // 1. DDL names, rebound pinyin names, and sheet_* names
    for (const mode of ['ddl', 'pinyin', 'sheet']) {
        const db = new sqlite.DatabaseSync(':memory:');
        try {
            const names = mode === 'ddl'
                ? { anchor: 'global_state', chronicle: 'chronicle', calendar: 'small_calendar_days' }
                : mode === 'pinyin'
                    ? { anchor: 'quanjushujubiao', chronicle: 'jiyaobiao', calendar: 'xiaorilibiao' }
                    : { anchor: 'sheet_quan_ju_shu_ju_biao', chronicle: 'sheet_ji_yao_biao', calendar: 'sheet_xiao_ri_li_biao' };
            seedChronicle(db, names);
            seedCalendar(db, names.calendar);

            if (mode === 'sheet') {
                assert.equal(readRows(db, chronicle.buildChronicleTodayRelationSignatureSql(names.anchor, names.chronicle))[0].pending_update_count, 4);
                assert.equal(readRows(db, calendar.buildSmallCalendarDerivedFieldsSignatureSql(names.calendar))[0].pending_update_count, 2);
            }
            const cSql = mode === 'pinyin'
                ? rebind(chronicle.buildChronicleTodayRelationUpdateSql(), [['global_state', names.anchor], ['chronicle', names.chronicle]])
                : mode === 'sheet'
                    ? chronicle.buildChronicleTodayRelationUpdateSql(names.anchor, names.chronicle)
                    : chronicle.buildChronicleTodayRelationUpdateSql();
            const calSql = mode === 'pinyin'
                ? rebind(calendar.buildSmallCalendarDerivedFieldsUpdateSql(), [['small_calendar_days', names.calendar]])
                : mode === 'sheet'
                    ? calendar.buildSmallCalendarDerivedFieldsUpdateSql(names.calendar)
                    : calendar.buildSmallCalendarDerivedFieldsUpdateSql();
            if (mode === 'pinyin') {
                assert.ok(!cSql.includes('chronicle.row_id') && !calSql.includes('small_calendar_days.row_id'));
            }
            db.exec(cSql);
            db.exec(calSql);
            assert.deepEqual(readRows(db, `SELECT row_id, today_relation FROM ${names.chronicle} ORDER BY row_id`), expectedChronicle);
            assert.deepEqual(readRows(db, `SELECT row_id, weekday_text, month_days FROM ${names.calendar} ORDER BY row_id`), expectedCalendar);
            if (mode === 'sheet') {
                assert.equal(readRows(db, chronicle.buildChronicleTodayRelationSignatureSql(names.anchor, names.chronicle))[0].pending_update_count, 0);
                assert.equal(readRows(db, calendar.buildSmallCalendarDerivedFieldsSignatureSql(names.calendar))[0].pending_update_count, 0);
            }
        } finally { db.close(); }
    }

    // 2. Endpoint range merging, fallback, signature convergence, invalid anchor & calendar boundaries
    const rangeDb = new sqlite.DatabaseSync(':memory:');
    try {
        seedChronicle(rangeDb, { anchor: 'global_state', chronicle: 'chronicle' });
        rangeDb.exec("UPDATE global_state SET cur_time = '2026-10-17 00:05'; DELETE FROM chronicle;");
        const cases = [
            ['2026-10-16 23:45 ~ 2026-10-17 00:05', '昨天 ~ 今天', '今天'],
            ['2026-10-17 00:01 ~ 2026-10-17 00:05', '今天', '今天'],
            ['2026-10-16 08:00 ~ 2026-10-16 09:00', '昨天'],
            ['2026-10-15 23:45 ~ 2026-10-16 00:05', '前天 ~ 昨天'],
            ['2026-10-16 23:45 ~ 2026-10-18 00:05', '昨天 ~ 明天'],
            ['2026-10-17 23:45 ~ 2026-10-18 00:05', '今天 ~ 明天'],
            ['无法解析 ~ 2026-10-17 00:05', '今天'],
            ['2026-10-16 23:45 ~ 无法解析', '昨天'],
            ['无法解析 ~ 仍无法解析', '保留原值', '保留原值'],
            ['2026-10-17 00:05', '今天'],
            ['', '保留空跨度', '保留空跨度'],
            [' 2026-10-16 23:45   ~   2026-10-17 00:05 ', '昨天 ~ 今天'],
            ['2026-09-01 08:00 ~ 2026-09-02 09:00', '一个半月前'],
            ['2025-10-22 08:00 ~ 2025-10-23 09:00', '一年前 ~ 半年前'],
            ['2026-11-01 08:00 ~ 2026-11-02 09:00', '半个月后 ~ 16天后'],
        ];
        const insert = rangeDb.prepare('INSERT INTO chronicle (row_id, time_span, today_relation) VALUES (?, ?, ?)');
        cases.forEach(([span, , init = '旧值'], i) => insert.run(i + 1, span, init));
        const sigSql = chronicle.buildChronicleTodayRelationSignatureSql();
        const updSql = chronicle.buildChronicleTodayRelationUpdateSql();
        const before = readRows(rangeDb, sigSql)[0];
        assert.equal(before.pending_update_count, cases.filter(([, exp, init = '旧值']) => init !== exp).length);
        assert.equal(before.invalid_count, 1);
        assert.equal(before.invalid_row_ids, '9');
        assert.deepEqual(readRows(rangeDb, chronicle.buildChronicleInvalidTimeSpanDebugSql()), [{ row_id: 9, time_span: '无法解析 ~ 仍无法解析' }]);
        rangeDb.exec(updSql);
        assert.deepEqual(readRows(rangeDb, 'SELECT row_id, today_relation FROM chronicle ORDER BY row_id'), cases.map(([, today_relation], i) => ({ row_id: i + 1, today_relation })));
        const after = readRows(rangeDb, sigSql)[0];
        assert.equal(after.pending_update_count, 0);
        assert.equal(after.source_signature, before.source_signature);
        assert.notEqual(after.input_signature, before.input_signature);
        rangeDb.exec(updSql);
        assert.equal(readRows(rangeDb, 'SELECT changes() AS count')[0].count, 0);
        rangeDb.exec("UPDATE chronicle SET today_relation = '今天' WHERE row_id = 1;");
        assert.equal(readRows(rangeDb, sigSql)[0].pending_update_count, 1);
        rangeDb.exec(updSql);
        assert.equal(readRows(rangeDb, sigSql)[0].pending_update_count, 0);

        const stableRows = readRows(rangeDb, 'SELECT row_id, today_relation FROM chronicle ORDER BY row_id');
        rangeDb.exec("UPDATE global_state SET cur_time = '无法解析';");
        rangeDb.exec(updSql);
        assert.equal(readRows(rangeDb, sigSql)[0].pending_update_count, 0);
        assert.deepEqual(readRows(rangeDb, 'SELECT row_id, today_relation FROM chronicle ORDER BY row_id'), stableRows);
        rangeDb.exec('DELETE FROM global_state;');
        rangeDb.exec(updSql);
        assert.deepEqual(readRows(rangeDb, 'SELECT row_id, today_relation FROM chronicle ORDER BY row_id'), stableRows);

        for (const [anchor, span] of [
            ['2026-11-01 00:05', '2026-10-31 23:45 ~ 2026-11-01 00:05'],
            ['2027-01-01 00:05', '2026-12-31 23:45 ~ 2027-01-01 00:05'],
            ['2024-03-01 00:05', '2024-02-29 23:45 ~ 2024-03-01 00:05'],
        ]) {
            rangeDb.exec('DELETE FROM chronicle;');
            rangeDb.prepare('INSERT OR REPLACE INTO global_state (row_id, cur_time) VALUES (1, ?)').run(anchor);
            insert.run(1, span, '今天');
            rangeDb.exec(updSql);
            assert.equal(readRows(rangeDb, 'SELECT today_relation FROM chronicle')[0].today_relation, '昨天 ~ 今天');
            assert.equal(readRows(rangeDb, sigSql)[0].pending_update_count, 0);
        }
    } finally { rangeDb.close(); }

    // 3. Signed negative years (both positive & negative story anchor)
    const signedDb = new sqlite.DatabaseSync(':memory:');
    try {
        seedChronicle(signedDb, { anchor: 'global_state', chronicle: 'chronicle' });
        signedDb.exec(`
            UPDATE global_state SET cur_time = '2012-02-11 12:00';
            DELETE FROM chronicle;
            INSERT INTO chronicle (row_id, time_span, today_relation) VALUES
                (1, '2012-02-11 08:00 ~ -2012-02-11 09:00', ''),
                (2, '-2012-02-11 08:00 ~ -2012-02-11 09:00', ''),
                (3, '-2012-02-11 08:00 ~ 2012-02-11 09:00', '');
        `);
        const sigSql = chronicle.buildChronicleTodayRelationSignatureSql();
        const updSql = chronicle.buildChronicleTodayRelationUpdateSql();
        assert.deepEqual(readRows(signedDb, sigSql).map(({ invalid_count, pending_update_count }) => ({ invalid_count, pending_update_count })), [{ invalid_count: 0, pending_update_count: 3 }]);
        signedDb.exec(updSql);
        assert.deepEqual(readRows(signedDb, 'SELECT row_id, today_relation FROM chronicle ORDER BY row_id'), [
            { row_id: 1, today_relation: '今天 ~ 4082年半前' },
            { row_id: 2, today_relation: '4082年半前' },
            { row_id: 3, today_relation: '4082年半前 ~ 今天' },
        ]);
        assert.equal(readRows(signedDb, sigSql)[0].pending_update_count, 0);
        signedDb.exec("UPDATE global_state SET cur_time = '-2012-02-11 12:00'");
        signedDb.exec(updSql);
        assert.deepEqual(readRows(signedDb, 'SELECT row_id, today_relation FROM chronicle ORDER BY row_id'), [
            { row_id: 1, today_relation: '4082年半后 ~ 今天' },
            { row_id: 2, today_relation: '今天' },
            { row_id: 3, today_relation: '今天 ~ 4082年半后' },
        ]);
        assert.equal(readRows(signedDb, sigSql)[0].pending_update_count, 0);
    } finally { signedDb.close(); }
}

async function testSmallCalendarContextSqlAndSceneContracts() {
    const sqlMod = await importModule('modules/phone-core/derived-fields/small-calendar-derived-fields-sql.js');
    const runtimeMod = await importModule('modules/phone-core/derived-fields/small-calendar-derived-fields.js');

    assert.deepEqual(sqlMod.SMALL_CALENDAR_DERIVED_FIELDS_REQUIRED_COLUMNS, ['row_id', 'date_text', 'weekday_text', 'month_days']);
    assert.equal(sqlMod.SMALL_CALENDAR_DERIVED_FIELDS_TABLE, 'small_calendar_days');
    assert.deepEqual(sqlMod.SMALL_CALENDAR_DERIVED_FIELDS_TABLES, ['xiaorilibiao', 'small_calendar_days', 'sheet_xiao_ri_li_biao']);

    const sigSql = sqlMod.buildSmallCalendarDerivedFieldsSignatureSql();
    const updSql = sqlMod.buildSmallCalendarDerivedFieldsUpdateSql();
    const pySigSql = sqlMod.buildSmallCalendarDerivedFieldsSignatureSql('xiaorilibiao');
    const pyUpdSql = sqlMod.buildSmallCalendarDerivedFieldsUpdateSql('xiaorilibiao');
    const allSql = `${sigSql}\n${updSql}\n${pySigSql}\n${pyUpdSql}`;
    for (const token of ['small_calendar_days', 'date_text', 'weekday_text', 'month_days', '星期一', '星期日', 'source_signature', 'input_signature', 'pending_update_count', 'date(TRIM(date_text)) = TRIM(date_text)', 'strftime']) {
        assert.ok(allSql.includes(token), `小日历 SQL 缺少 ${token}`);
    }
    assert.ok(updSql.includes('row_id AS target_row_id') && updSql.includes('FROM computed_calendar_fields') && updSql.includes('WHERE row_id = computed_calendar_fields.target_row_id'));
    assert.ok(!updSql.includes('small_calendar_days.row_id'));
    assert.ok(pySigSql.includes('FROM xiaorilibiao') && pyUpdSql.includes('UPDATE xiaorilibiao'));
    assert.ok(!/;\s*\S/.test(sigSql) && !/;\s*\S/.test(updSql));

    // Context resolver behavior matrix
    const readyCalls = [];
    assert.deepEqual(await runtimeMod.resolveSmallCalendarDerivedFieldsContext({
        getTableAvailability: async () => ({ status: 'present' }),
        queryTableRows: async (opts) => { readyCalls.push({ ...opts, columns: [...opts.columns] }); return { ok: true, code: 'ok', rows: [], columns: [], values: [], rowCount: 0 }; },
    }), { status: 'ready', context: { tableName: 'xiaorilibiao' } });
    assert.deepEqual(readyCalls, [{ tableName: 'xiaorilibiao', columns: [...sqlMod.SMALL_CALENDAR_DERIVED_FIELDS_REQUIRED_COLUMNS], limit: 1 }]);

    const legacyCalls = [];
    assert.deepEqual(await runtimeMod.resolveSmallCalendarDerivedFieldsContext({
        getTableAvailability: async (t) => ({ status: t === 'xiaorilibiao' ? 'absent' : 'present' }),
        queryTableRows: async (opts) => { legacyCalls.push(opts.tableName); return { ok: true, code: 'ok', rows: [], columns: [], values: [], rowCount: 0 }; },
    }), { status: 'ready', context: { tableName: 'small_calendar_days' } });
    assert.deepEqual(legacyCalls, ['small_calendar_days']);

    const sheetCalls = [];
    assert.deepEqual(await runtimeMod.resolveSmallCalendarDerivedFieldsContext({
        getTableAvailability: async (t) => ({ status: t === 'sheet_xiao_ri_li_biao' ? 'present' : 'absent' }),
        queryTableRows: async (opts) => { sheetCalls.push(opts.tableName); return { ok: true, code: 'ok', rows: [], columns: [], values: [], rowCount: 0 }; },
    }), { status: 'ready', context: { tableName: 'sheet_xiao_ri_li_biao' } });
    assert.deepEqual(sheetCalls, ['sheet_xiao_ri_li_biao']);

    let absentQueries = 0;
    assert.deepEqual(await runtimeMod.resolveSmallCalendarDerivedFieldsContext({
        getTableAvailability: async () => ({ status: 'absent' }),
        queryTableRows: async () => { absentQueries += 1; return { ok: false, code: 'table_not_found' }; },
    }), { status: 'completed' });
    assert.equal(absentQueries, 0);

    let unavailQueries = 0;
    assert.deepEqual(await runtimeMod.resolveSmallCalendarDerivedFieldsContext({
        getTableAvailability: async () => ({ status: 'unavailable' }),
        queryTableRows: async () => { unavailQueries += 1; return { ok: false, code: 'runtime_not_ready' }; },
    }), { status: 'runtime-not-ready' });
    assert.equal(unavailQueries, 0);

    const schemaBlocked = await runtimeMod.resolveSmallCalendarDerivedFieldsContext({
        getTableAvailability: async () => ({ status: 'present' }),
        queryTableRows: async () => ({ ok: false, code: 'column_not_resolved', message: 'month_days missing' }),
    });
    assert.equal(schemaBlocked.status, 'completed');
    assert.equal(schemaBlocked.warning?.action, 'small-calendar-derived-fields.schema-blocked');

    assert.deepEqual(await runtimeMod.resolveSmallCalendarDerivedFieldsContext({
        getTableAvailability: async () => ({ status: 'present' }),
        queryTableRows: async () => ({ ok: false, code: 'runtime_not_ready', message: 'warming' }),
    }), { status: 'runtime-not-ready' });

    const transient = { ok: false, code: 'query_failed', message: 'temporary read failure' };
    const qFail = await runtimeMod.resolveSmallCalendarDerivedFieldsContext({
        getTableAvailability: async () => ({ status: 'present' }),
        queryTableRows: async () => transient,
    });
    assert.equal(qFail.status, 'query-failed');
    assert.equal(qFail.result, transient);

    assert.deepEqual(await runtimeMod.resolveSmallCalendarDerivedFieldsContext({
        getTableAvailability: async () => ({ status: 'present' }),
        queryTableRows: async () => ({ ok: false, code: 'table_not_found', message: 'stale' }),
    }), { status: 'completed' });

    // Background ownership + no legacy SQLite physical probe + live/diary scene contracts
    const bgSrc = readSource('modules/phone-core/background-services.js');
    const lifecycleSrc = readSource('modules/phone-core/lifecycle.js');
    const sqlSrc = readSource('modules/phone-core/derived-fields/small-calendar-derived-fields-sql.js');
    const rtSrc = readSource('modules/phone-core/derived-fields/small-calendar-derived-fields.js');
    assert.ok(bgSrc.includes('startSmallCalendarDerivedFieldsInjection') && bgSrc.includes('stopSmallCalendarDerivedFieldsInjection'));
    assert.ok(!lifecycleSrc.includes('startSmallCalendarDerivedFieldsInjection') && !lifecycleSrc.includes('stopSmallCalendarDerivedFieldsInjection'));
    for (const forbidden of ['sqlite_master', 'pragma_table_info', 'probeSqliteCapabilityViaApi', 'buildSmallCalendarDerivedFieldsAvailabilitySql']) {
        assert.ok(!`${rtSrc}\n${sqlSrc}`.includes(forbidden));
    }

    const liveSrc = readSource('modules/phone-theater/scenes/live.js');
    for (const bad of ['状态标签', '当前状态', '乐子强度', '主推角色/阵营', '正在直播', '正常滚动', "'Stage'", '>Stage<']) {
        assert.ok(!liveSrc.includes(bad), `直播页不得残留旧字段：${bad}`);
    }
    for (const good of ['剧情弹幕串', '推角弹幕串', '对线弹幕串']) assert.ok(liveSrc.includes(good));
    const diarySrc = readSource('modules/phone-theater/scenes/diary.js');
    for (const good of ['INLINE_POSTSCRIPT_PATTERN', 'parseDiaryPostscriptBody', 'splitDiaryLineByPostscripts', 'POSTSCRIPT_PATTERN']) {
        assert.ok(diarySrc.includes(good));
    }
    const diaryPage = readSource('modules/phone-theater/builtin/diary.js');
    assert.ok(diaryPage.includes("el('del'") && diaryPage.includes('PS|PPS'));
}

runSuite('derived-fields-behavior', [
    ['scheduler lifecycle, retry/backoff, circuit breaker, fill pause & queue invalidation', testDerivedFieldsSchedulerBehavior],
    ['SQLite execution: 3 table name modes, range endpoints, calendar edges & signed years', testDerivedFieldsSqlExecution],
    ['small-calendar context resolver, SQL contract, background ownership & live/diary scenes', testSmallCalendarContextSqlAndSceneContracts],
]);
