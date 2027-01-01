import { bodyDialogueService } from '../body-dialogue/runtime.js';
import { isDialoguePersonName } from '../body-dialogue/config.js';
import { bodyDialogueRepository } from '../body-dialogue/repository.js';
import { readDialogueLibrary } from '../body-dialogue/resources.js';
import { getQQV2Facade } from '../qq-v2/runtime/default-runtime.js';
import { resolvePlatformAvatarAssetId } from '../qq-v2/ui/media-kit.js';
import { resolveQQProfileVoice } from '../qq-v2/voice/contact-voice.js';

const avatarId = friend => friend && resolvePlatformAvatarAssetId(friend, friend.platform);

async function readFriendAvatar(assetId) {
    if (!assetId) return null;
    return (await getQQV2Facade()?.query.avatarBlob({ assetId }))?.blob;
}

export async function readPreviewAvatar({ body, friend }) {
    const mediaId = body?.avatar?.mediaId;
    return (mediaId && (await bodyDialogueRepository.getMedia(mediaId))?.blob) || readFriendAvatar(avatarId(friend));
}

// 单选只更新编辑草稿。批量新增通过正文已有的导入事务保存独立副本。
export async function prepareDialoguePeople(entries, options, current) {
    const drafts = [];
    let missing = 0;
    const needsVoices = options.voice && entries.some(e => e.friend?.voiceId || e.friend?.voice);
    const voices = needsVoices ? (await readDialogueLibrary({ images: false }).catch(() => null))?.voices || [] : [];
    for (const { name, friend } of entries) {
        if (!current()) throw new Error('聊天已切换或页面已关闭');
        const draft = { name };
        const assetId = options.avatar && avatarId(friend);
        if (assetId) {
            const blob = await readFriendAvatar(assetId).catch(() => null);
            if (blob instanceof Blob) draft.avatar = { blob };
            else missing++;
        }
        if (needsVoices && (friend?.voiceId || friend?.voice)) {
            const voice = resolveQQProfileVoice(friend, voices);
            if (voice) draft.voice = voice;
            else missing++;
        }
        drafts.push(draft);
    }
    return { drafts, missing };
}

export async function addDialoguePeople(entries, options, scope, current, selection = []) {
    const valid = entries.filter(entry => isDialoguePersonName(entry.name));
    if (!valid.length) return '姓名含对白分隔符，未创建正文人物';
    // 选人时已读过名单。手写添加没有名单，仅在需要带入资料时预查。
    let known = selection?.filter(entry => entry.body);
    if (!selection && (options.avatar || options.voice)) known = await bodyDialogueService.listPeople();
    const existing = new Set(known?.map(person => person.name));
    const pending = existing.size ? valid.filter(entry => !existing.has(entry.name)) : valid;
    const { drafts, missing } = await prepareDialoguePeople(pending, options, current);
    const { added } = drafts.length ? await bodyDialogueService.importPeople(scope.card, drafts, false, current) : { added: 0 };
    const skipped = valid.length - added;
    return '新增正文人物 ' + added + ' 位' + (skipped ? '，跳过同名 ' + skipped + ' 位' : '')
        + (entries.length > valid.length ? '，跳过姓名格式不符 ' + (entries.length - valid.length) + ' 位' : '')
        + (missing ? '，有 ' + missing + ' 项头像或音色未能带入' : '');
}
