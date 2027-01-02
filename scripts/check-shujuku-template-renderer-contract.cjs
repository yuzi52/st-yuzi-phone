const { assert, importModule, runSuite } = require('./helpers/test-env.cjs');

const sqlCell = (col, val) => ({ columns: [col], values: [[val]], rows: [{ [col]: val }] });
const heroStatsTable = (rows = [['姓名', '攻击'], ['勇者', '25']]) => ({
    sheet_0: { name: '角色属性表', content: rows },
});

async function testSqlAndOrmQueries() {
    const { renderShujukuTemplate: render } = await importModule('modules/worldbook-reading/shujuku-template-renderer.js');

    // SQL scalar, missing runtime verbatim & request-local alias isolation
    assert.equal(await render('总数量: {[sql "SELECT SUM(quantity) FROM inventory"]}', { querySql: async () => sqlCell('SUM(quantity)', 9) }), '总数量: 9');
    const rawSql = '总数量: {[sql "SELECT SUM(quantity) FROM inventory"]}';
    assert.equal(await render(rawSql, {}), rawSql);
    const aliasRt = { querySql: async () => sqlCell('total', 9) };
    assert.deepEqual([
        await render('{[sql "SELECT SUM(quantity) FROM inventory" as total]}总数=$v:total', aliasRt),
        await render('总数=$v:total', aliasRt),
    ], ['总数=9', '总数=$v:total']);

    // Invalid alias must not execute
    const badAlias = '{[sql "SELECT 9" as 9bad]}值=$v:9bad';
    assert.equal(await render(badAlias, { querySql() { throw new Error('invalid SQL alias must not execute'); } }), badAlias);

    // ORM where/get, whereIn/count, modifiers/list, orWhere, distinct/groupBy/having/all, aggregates, calc, value, exists
    assert.equal(await render("你有 {[db.背包物品表.where('物品名称', '铁剑').get('数量')]} 把铁剑", {
        querySql: async (sql, params) => (sql.includes('背包物品表') && sql.includes('物品名称') && params?.[0] === '铁剑' ? sqlCell('数量', 3) : null),
    }), '你有 3 把铁剑');

    assert.equal(await render("共 {[db.背包物品表.whereIn('物品名称', ['铁剑', '魔法书']).count()]} 种目标物品", {
        querySql: async (sql, params) => (sql.includes('COUNT(*)') && params?.join('|') === '铁剑|魔法书' ? sqlCell('COUNT(*)', 2) : null),
    }), '共 2 种目标物品');

    assert.equal(await render(
        "结果：{[db.背包物品表.whereBetween('数量', 10, 2).whereNotIn('状态', ['禁用']).whereNotNull('名称').whereLike('名称', '%剑%').orderBy('数量', 'DESC').limit(2).offset(1).list('名称')]}",
        {
            querySql: async (sql, params) => {
                const ok = ['BETWEEN', 'NOT IN', 'IS NOT NULL', 'LIKE', 'ORDER BY', 'LIMIT 2', 'OFFSET 1'].every((p) => sql.includes(p));
                return ok && params?.join('|') === '2|10|禁用|%剑%' ? { columns: ['名称'], values: [['铁剑'], ['银剑']], rows: [{ 名称: '铁剑' }, { 名称: '银剑' }] } : null;
            },
        },
    ), '结果：铁剑, 银剑');

    assert.equal(await render("人物：{[db.重要角色表.where('姓名', '艾莉').orWhere('姓名', '本').list('姓名')]}", {
        querySql: async (sql, params) => (sql.includes(') OR (') && params?.join('|') === '艾莉|本' ? { columns: ['姓名'], values: [['艾莉'], ['本']], rows: [{ 姓名: '艾莉' }, { 姓名: '本' }] } : null),
    }), '人物：艾莉, 本');

    assert.equal(await render("{[db.背包物品表.distinct().groupBy('类别').having('COUNT(*) > 1').all()]}", {
        querySql: async (sql) => (sql.startsWith('SELECT DISTINCT') && sql.includes('GROUP BY') && sql.includes('HAVING COUNT(*) > 1')
            ? { columns: ['类别', '数量'], values: [['武器', 2], ['药剂', 3]], rows: [{ 类别: '武器', 数量: 2 }, { 类别: '药剂', 数量: 3 }] } : null),
    }), '类别: 武器, 数量: 2\n类别: 药剂, 数量: 3');

    assert.equal(await render("总和={[db.背包物品表.sum('数量')]}，平均={[db.背包物品表.avg('数量')]}，最大={[db.背包物品表.max('数量')]}，最小={[db.背包物品表.min('数量')]}", {
        querySql: async (sql) => {
            const found = Object.entries({ 'SUM(': 9, 'AVG(': 3, 'MAX(': 5, 'MIN(': 1 }).find(([m]) => sql.includes(m));
            return found ? sqlCell('value', found[1]) : null;
        },
    }), '总和=9，平均=3，最大=5，最小=1');

    assert.equal(await render("{[db.背包物品表.where('物品名称', '铁剑').get('数量') as sword_count]}{[db.calc(\"$v:sword_count * 10\") as damage]}伤害: $v:damage", {
        querySql: async (sql) => (sql.startsWith('SELECT 3 * 10') ? sqlCell('value', 30) : sqlCell('数量', 3)),
    }), '伤害: 30');

    assert.equal(await render("结果={[db.背包物品表.where('类别', '武器').value('SUM(数量) * 2 + 100')]}", {
        querySql: async (sql, params) => (sql.includes('SUM(数量) * 2 + 100') && params?.[0] === '武器' ? sqlCell('value', 118) : null),
    }), '结果=118');

    assert.equal(await render("存在={[db.背包物品表.where('物品名称', '铁剑').exists()]}", {
        querySql: async (sql) => (sql.startsWith('SELECT EXISTS(') ? sqlCell('e', 1) : null),
    }), '存在=true');

    // toSQL (no exec), negative offset clamp, terminal must be last
    const noExec = { querySql() { throw new Error('toSQL must not execute'); } };
    assert.equal(await render("SQL={[db.背包物品表.where('状态', \"可'用\").orderBy('数量', 'DESC').toSQL()]}", noExec),
        'SQL=SELECT * FROM "背包物品表" WHERE "状态" = \'可\'\'用\' ORDER BY "数量" DESC');
    assert.equal(await render('SQL={[db.背包物品表.offset(-2).toSQL()]}', noExec),
        'SQL=SELECT * FROM "背包物品表" LIMIT -1 OFFSET 0');
    assert.equal(await render("非法={[db.背包物品表.get('数量').where('状态', '可用')]}", { querySql: () => sqlCell('数量', 3) }), '非法=');
}

async function testNumericTagsAndDocumentOrder() {
    const { renderShujukuTemplate: render } = await importModule('modules/worldbook-reading/shujuku-template-renderer.js');

    // Request-local random/calc/max/min
    const source = '<random id="dice" min="5" max="5" /><calc id="total" expr="$random:dice * 2 + 3" />'
        + '<max id="highest" values="$calc:total, 10, 3" /><min id="lowest" values="$random:dice, 2, 9" />'
        + '掷骰=$random:dice;总数=$calc:total;最大=$max:highest;最小=$min:lowest';
    assert.deepEqual([await render(source, {}), await render('未定义=$calc:total', {})], ['掷骰=5;总数=13;最大=13;最小=2', '未定义=$calc:total']);

    // Reading cells from table snapshot & missing table runtime verbatim
    assert.equal(await render('<calc id="boosted" expr="cell:角色属性表/勇者/攻击 + 5" /><max id="peak" values="cell:角色属性表/勇者/攻击, $calc:boosted" />攻击=$calc:boosted;峰值=$max:peak', {
        exportTableAsJson: () => heroStatsTable(),
    }), '攻击=30;峰值=30');
    const calcCellOnly = '<calc id="boosted" expr="cell:角色属性表/勇者/攻击 + 5" />攻击=$calc:boosted';
    assert.equal(await render(calcCellOnly, {}), calcCellOnly);

    // Malformed random tag stays verbatim
    const badRandom = '<random id="dice" max="5" />结果=$random:dice';
    assert.equal(await render(badRandom, { random: () => 0 }), badRandom);

    // Document-order execution across calc / max / min
    assert.deepEqual([
        await render('<max id="top" values="10,20" /><calc id="final" expr="$max:top + 5" />结果=$calc:final', {}),
        await render('<min id="lo" values="1,2" /><max id="hi" values="$min:lo,5" /><calc id="sum" expr="$min:lo + $max:hi" />结果=$min:lo/$max:hi/$calc:sum', {}),
        await render('<calc id="a" expr="1+2" /><max id="m" values="$calc:a,5" /><min id="n" values="$max:m,4" /><calc id="b" expr="$calc:a + $min:n" />结果=$calc:a/$max:m/$min:n/$calc:b', {}),
    ], ['结果=25', '结果=1/5/6', '结果=3/5/4/7']);
}

async function testConditionsBranchesAndVariableInterpolation() {
    const { renderShujukuTemplate: render } = await importModule('modules/worldbook-reading/shujuku-template-renderer.js');

    // Nested seed branches & depth limit (10)
    const seedRt = { seedContent: '勇者拔出铁剑，准备战斗' };
    assert.deepEqual([
        await render('<if seed="战斗">外层<if seed="魔法">错<else>内层</if><else>外错</if>', seedRt),
        await render(`${'<if seed="战斗">'.repeat(11)}命中${'</if>'.repeat(11)}`, seedRt),
    ], ['外层内层', '<if seed="战斗">命中</if>']);

    // Cell conditions (3-part, swapped row/col, 2-part column match, missing table runtime)
    assert.equal(await render('<if cell="角色属性表/勇者/攻击 ≥ 25">达标<else>未达标</if>', { exportTableAsJson: () => heroStatsTable() }), '达标');
    assert.equal(await render('<if cell="角色属性表/攻击/勇者 == 25">命中<else>未命中</if>', { exportTableAsJson: () => heroStatsTable() }), '命中');
    assert.equal(await render('<if cell="角色属性表/数值 > 50">有高属性<else>无高属性</if>', {
        exportTableAsJson: () => heroStatsTable([['属性', '数值'], ['攻击', '25'], ['生命', '80']]),
    }), '有高属性');
    const cellOnly = '<if cell="角色属性表/勇者/攻击 > 20">命中<else>未命中</if>';
    assert.equal(await render(cellOnly, {}), cellOnly);

    // Combined cond, db/sql conditions, inline random & missing query runtime verbatim
    assert.equal(await render(
        '<random id="dice" min="5" max="5" /><calc id="total" expr="10 + 5" />{[sql "SELECT 9" as stock]}'
        + '<if cond="seed:战斗 & cell:角色属性表/勇者/攻击 >= 25 & random:dice == 5 & calc:total == 15 & v:stock == 9">组合命中<else>组合失败</if>',
        { seedContent: '勇者开始战斗', querySql: () => sqlCell('stock', 9), exportTableAsJson: () => heroStatsTable() },
    ), '组合命中');

    assert.equal(await render(
        '<if db="db.背包物品表.count() > 2">有物品<else>无物品</if>|<if sql="SELECT 1 WHERE 1=0">错误<else>正常</if>|<if sql="SELECT * FROM missing_table">错误<else>查询降级</if>',
        { querySql: (sql) => (sql.includes('COUNT(*)') ? sqlCell('COUNT(*)', 3) : sql === 'SELECT 1 WHERE 1=0' ? sqlCell('1', 0) : null) },
    ), '有物品|正常|查询降级');

    assert.equal(await render('<if cond="db:背包物品表.count() > 2 & sql:SELECT 1">双查询命中<else>双查询失败</if>', {
        querySql: (sql) => sqlCell('value', sql.includes('COUNT(*)') ? 3 : 1),
    }), '双查询命中');

    assert.equal(await render('<if cond="random:1-100 > 80">稀有事件<else>普通事件</if>', { random: () => 0.99 }), '稀有事件');

    const dbSource = '{[db.背包物品表.count()]}|{[sql "SELECT 1"]}|<if db="db.背包物品表.count() > 2">有<else>无</if>|<if sql="SELECT 1">有<else>无</if>|<if cond="seed:战斗 & db:背包物品表.count() > 2">命中<else>未命中</if>|<if cond="seed:战斗 & sql:SELECT 1">命中<else>未命中</if>';
    assert.equal(await render(dbSource, { seedContent: '战斗' }), dbSource);

    // Variable interpolation identifier boundaries & use inside if db/cond/seed/cell/sql
    const seenParams = [];
    const interpRendered = await render(
        '{[sql "SELECT \'勇者\'" as hero]}{[sql "SELECT 95" as score]}'
        + '「$v:hero」|$v:hero：$v:score点|'
        + '<if db="角色表.where(\'名字\', $v:hero).exists()">裸参「$v:hero」<else>失</if>|'
        + '<if db="角色表.where(\'名字\', \'$v:hero\').exists()">引号「$v:hero」<else>失</if>|'
        + '<if cond="db:角色表.where(\'名字\', $v:hero).exists() & v:score >= 90">组合命中<else>失</if>|'
        + '<if seed="$v:hero">种子命中<else>失</if>|'
        + '<if cell="角色属性表/$v:hero/攻击 >= 25">单元格命中<else>失</if>|'
        + '<if sql="SELECT 1 WHERE $v:score > 50">SQL命中<else>失</if>',
        {
            seedContent: '欢迎勇者来到冒险公会',
            exportTableAsJson: () => heroStatsTable([['姓名', '攻击'], ['勇者', '30']]),
            async querySql(sql, params) {
                if (sql.includes("SELECT '勇者'")) return sqlCell('hero', '勇者');
                if (sql.includes('SELECT 95')) return sqlCell('score', 95);
                if (sql.startsWith('SELECT EXISTS(') && sql.includes('角色表')) { seenParams.push(params); return sqlCell('e', params?.[0] === '勇者' ? 1 : 0); }
                if (sql === 'SELECT 1 WHERE 95 > 50') return sqlCell('1', 1);
                return null;
            },
        },
    );
    assert.equal(interpRendered, '「勇者」|勇者：95点|裸参「勇者」|引号「勇者」|组合命中|种子命中|单元格命中|SQL命中');
    assert.deepEqual(seenParams, [['勇者'], ['勇者'], ['勇者']]);
}

runSuite('shujuku-template-renderer-contract', [
    ['SQL & ORM queries, modifiers, aggregates & safety guards', testSqlAndOrmQueries],
    ['numeric tags (random/calc/max/min) & document-order execution', testNumericTagsAndDocumentOrder],
    ['conditions, nested branches & variable interpolation boundaries', testConditionsBranchesAndVariableInterpolation],
]);
