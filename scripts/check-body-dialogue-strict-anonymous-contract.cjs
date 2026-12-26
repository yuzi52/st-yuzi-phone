const assert = require('assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = process.cwd();

function toModuleUrl(relativePath) {
    return pathToFileURL(path.join(ROOT, relativePath)).href;
}

async function run() {
    const configMod = await import(toModuleUrl('modules/body-dialogue/config.js'));
    const schemaMod = await import(toModuleUrl('modules/settings/schema.js'));
    const {
        BODY_DIALOGUE_PROMPTS,
        bodyDialogueDefaultPrompts,
        normalizeBodyDialogue,
        composeBodyDialoguePrompt,
        parseBodyDialogue,
        hasBodyDialogueFeatures,
    } = configMod;

    // 1. Default compatibility: both toggles off, prompts & parser unchanged
    const defaults = normalizeBodyDialogue({ enabled: true });
    assert.equal(defaults.strictNamed, false);
    assert.equal(defaults.anonymousRole, false);
    assert.equal(defaults.prompts.base, BODY_DIALOGUE_PROMPTS.base);
    assert.equal(
        composeBodyDialoguePrompt(defaults),
        `${BODY_DIALOGUE_PROMPTS.base}\n\n${BODY_DIALOGUE_PROMPTS.name}`,
    );

    const sampleProse = [
        '傍晚，他走进「涩谷十字路口」，抬头看见招牌上写着「欲望风俗店」。',
        '「佐伯玲奈|过来一下。」',
        '「？？？（女）|不好意思，请问教务处怎么走？」',
        '「戴帽子的男人|前面的别挡路！」',
    ].join('\n');

    // Legacy mode (strictNamed: false) still captures plain 「...」
    const legacyParsed = parseBodyDialogue(sampleProse, defaults);
    assert.equal(legacyParsed.length, 5);
    assert.equal(legacyParsed[0].text, '涩谷十字路口');
    assert.equal(legacyParsed[0].name, '');

    // 2. strictNamed: true filters out non-dialogue 「地名/店名」 while keeping all named lines
    const strictCfg = normalizeBodyDialogue({ enabled: true, strictNamed: true });
    assert.equal(strictCfg.strictNamed, true);
    assert.ok(strictCfg.prompts.base.includes('严禁使用「」'));
    const strictParsed = parseBodyDialogue(sampleProse, strictCfg);
    assert.equal(strictParsed.length, 3);
    assert.deepEqual(
        strictParsed.map(item => [item.name, item.text]),
        [
            ['佐伯玲奈', '过来一下。'],
            ['？？？（女）', '不好意思，请问教务处怎么走？'],
            ['戴帽子的男人', '前面的别挡路！'],
        ],
    );

    // 3. Bilingual + strictNamed edge cases:
    //    - Standalone 「涩谷站」 right before bilingual pair must NOT break pairing
    //    - Adjacent plain 「东京」 「大阪」 must NOT pair into a nameless bubble
    const bilingualProse = [
        '他路过「涩谷站」',
        '「待って！」',
        '「佐伯玲奈|等等！」',
        '指示牌写着「东京」 「大阪」。',
    ].join('\n');
    const strictBilingual = normalizeBodyDialogue({ enabled: true, strictNamed: true, bilingual: true });
    const bilingualParsed = parseBodyDialogue(bilingualProse, strictBilingual);
    assert.equal(bilingualParsed.length, 1);
    assert.equal(bilingualParsed[0].name, '佐伯玲奈');
    assert.equal(bilingualParsed[0].originalText, '待って！');
    assert.equal(bilingualParsed[0].text, '等等！');

    // 4. strictNamed gracefully inactive when neither avatar nor voice is active
    const noIdentityStrict = normalizeBodyDialogue({ enabled: true, base: true, avatar: false, voice: false, strictNamed: true });
    assert.equal(noIdentityStrict.prompts.base, BODY_DIALOGUE_PROMPTS.base);
    const plainParsed = parseBodyDialogue('「普通对白」', noIdentityStrict);
    assert.equal(plainParsed.length, 1);
    assert.equal(plainParsed[0].text, '普通对白');

    // 5. anonymousRole toggle composition + all-off cleanliness
    const fullCfg = normalizeBodyDialogue({ enabled: true, strictNamed: true, anonymousRole: true });
    const fullPrompt = composeBodyDialoguePrompt(fullCfg);
    assert.ok(fullPrompt.includes('严禁使用「」'));
    assert.ok(fullPrompt.includes('对白格式为「姓名|对白」'));
    assert.ok(fullPrompt.includes('？？？（男）或？？？（女）'));
    assert.ok(fullPrompt.includes('戴帽子的男人'));

    const voiceOnlyAnon = normalizeBodyDialogue({ enabled: true, base: false, avatar: false, voice: true, anonymousRole: true });
    assert.equal(composeBodyDialoguePrompt(voiceOnlyAnon).includes('？？？（男）或？？？（女）'), false);

    const allOffAnon = normalizeBodyDialogue({ enabled: true, base: false, avatar: false, voice: false, bilingual: false, anonymousRole: true });
    assert.equal(hasBodyDialogueFeatures(allOffAnon), false);
    assert.equal(composeBodyDialoguePrompt(allOffAnon), '');

    // 6. User-authored base & anonymousRole text stay intact across toggle flips
    const customBase = '自定义基础规则：只允许对话使用「」。';
    const customAnon = '自定义匿名规则。';
    const customPreserved = normalizeBodyDialogue({
        enabled: true,
        strictNamed: true,
        anonymousRole: true,
        prompts: { base: customBase, anonymousRole: customAnon },
    });
    assert.equal(customPreserved.prompts.base, customBase);
    assert.equal(customPreserved.prompts.anonymousRole, customAnon);

    // Built-in strict base switches back cleanly when strictNamed turns off
    const switchedOff = normalizeBodyDialogue({
        enabled: true,
        strictNamed: false,
        prompts: { base: bodyDialogueDefaultPrompts({ strictNamed: true }).base },
    });
    assert.equal(switchedOff.prompts.base, BODY_DIALOGUE_PROMPTS.base);

    // 7. Settings schema validation round-trip
    const validated = schemaMod.validateSetting('bodyDialogue', {
        enabled: true,
        strictNamed: true,
        anonymousRole: true,
    });
    assert.equal(validated.valid, true);
    assert.equal(validated.value.strictNamed, true);
    assert.equal(validated.value.anonymousRole, true);

    console.log('[check-body-dialogue-strict-anonymous-contract] all assertions passed');
}

run().catch((error) => {
    console.error('[check-body-dialogue-strict-anonymous-contract] failed:', error);
    process.exitCode = 1;
});
