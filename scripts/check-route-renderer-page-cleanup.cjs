const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
const ROUTE_RENDERER = 'modules/phone-core/route-renderer.js';
const source = fs.readFileSync(path.join(ROOT, ROUTE_RENDERER), 'utf8');

function functionBlock(functionName) {
    const startNeedle = `function ${functionName}(`;
    const start = source.indexOf(startNeedle);
    assert.notEqual(start, -1, `${functionName}() should exist`);

    const nextFunction = source.indexOf('\nfunction ', start + startNeedle.length);
    const nextExport = source.indexOf('\nexport ', start + startNeedle.length);
    const candidates = [nextFunction, nextExport].filter((index) => index !== -1);
    const end = candidates.length > 0 ? Math.min(...candidates) : source.length;
    return source.slice(start, end);
}

function assertSourceIncludes(description, snippet) {
    assert.ok(source.includes(snippet), description);
}

async function main() {
    assertSourceIncludes(
        'route renderer should enumerate direct screen children instead of querying nested page content',
        'Array.from(screen.children)',
    );
    assertSourceIncludes(
        'route renderer should only clean direct phone-page children',
        "child.classList.contains('phone-page')",
    );
    const previousRemovalBlock = functionBlock('removeStaleRoutePages');
    assert.ok(previousRemovalBlock.includes('removeRoutePage(routePage);'),
        'replaced pages must release their lifecycle resources');
    assert.ok(
        !previousRemovalBlock.includes('renderToken'),
        'previous page removal should not accept or use renderToken',
    );

    const commitBlock = functionBlock('commitRoutePage');
    assert.ok(
        commitBlock.includes('removeStaleRoutePages(screen, [page]);'),
        'direct switching must retain only the committed page',
    );
    assert.ok(
        commitBlock.includes("page.classList.add('phone-page-active');"),
        'the committed page is active without an entrance-animation delay',
    );
    assert.doesNotMatch(source, /animationend|ROUTE_ANIMATION_FALLBACK_MS/,
        'direct switching must not retain animation listeners or fallback timers');
    assert.match(commitBlock, /logger\.debug\(\{\s*action: 'commit\.schedule\.skip'/,
        'stale frame skips are expected and should only be logged at debug level');

    const frames = new Map();
    let sequence = 0;
    global.window = {
        requestAnimationFrame(fn) { frames.set(++sequence, fn); return sequence; },
        cancelAnimationFrame(id) { frames.delete(id); },
    };
    global.HTMLElement = class {
        dataset = {};
        isConnected = false;
        querySelector() { return null; }
    };
    const screen = new HTMLElement();
    screen.isConnected = true;
    let candidate;
    global.document = {
        querySelector: () => screen,
        createElement: () => (candidate = new HTMLElement()),
        getElementById: () => null,
    };
    const { renderPhoneRoute } = await import('../modules/phone-core/route-renderer.js');
    const { registerRoutePageCleanup } = await import('../modules/phone-core/route-page-lifecycle.js');
    const { getPhoneCoreState } = await import('../modules/phone-core/state.js');
    const state = getPhoneCoreState();
    state.isPhoneActive = true;
    let disposed = 0;
    for (const reason of ['superseded', 'hidden']) {
        assert.equal(await renderPhoneRoute('table-generic:missing'), true);
        registerRoutePageCleanup(candidate, () => { disposed++; });
        if (reason === 'hidden') state.isPhoneActive = false;
        else state.routeRenderToken++;
        assert.equal(frames.size, 1);
        for (const run of frames.values()) run();
        frames.clear();
        assert.equal(disposed, reason === 'hidden' ? 2 : 1, 'stale candidate cleanup must run once');
        assert.equal(state.pendingRouteRefresh, reason === 'hidden');
    }

    console.log('[route-renderer-page-cleanup-check] passed');
    console.log(`- OK | ${ROUTE_RENDERER} switches directly to one active .phone-page`);
    console.log(`- OK | ${ROUTE_RENDERER} removes stale .phone-page siblings on commit`);
    console.log(`- OK | ${ROUTE_RENDERER} does not cancel previous-page removal with stale render tokens`);
    console.log(`- OK | ${ROUTE_RENDERER} disposes route-page lifecycle on every removal path`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
