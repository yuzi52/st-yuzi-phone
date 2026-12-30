// Automatic frame/bubble assignment is limited to new NPCs and the current user.
function choose(values, random) {
    if (!values.length) return null;
    const value = Number(random());
    return values[Math.max(0, Math.min(values.length - 1, Math.floor((Number.isFinite(value) ? value : 0) * values.length)))];
}
function matchingOutfits(state, person) {
    const assets = state.sharedResources?.imageLibraryAssets || {};
    return Object.values(state.sharedResources?.imageLibraryOutfits || {}).filter(outfit =>
        assets[outfit.avatarFrame]?.library === 'avatar-frame' && assets[outfit.bubble]?.library === 'bubble'
        && (!person.avatarFrameAssetId || person.avatarFrameAssetId === outfit.avatarFrame)
        && (!person.bubbleAssetId || person.bubbleAssetId === outfit.bubble));
}
function fillPersonProfileBackground(state, person, random) {
    const missing = !person.avatarFrameAssetId || !person.bubbleAssetId;
    const outfit = missing ? choose(matchingOutfits(state, person), random) : matchingOutfits(state, person)[0];
    if (!person.profileBackgroundAssetId && state.sharedResources?.imageLibraryAssets?.[outfit?.profileBackground]) person.profileBackgroundAssetId = outfit.profileBackground;
    return outfit;
}
export function assignPersonAppearance(state, person, random) {
    const assets = Object.values(state.sharedResources?.imageLibraryAssets || {});
    const outfit = fillPersonProfileBackground(state, person, random);
    for (const [field, slot, library] of [['avatarFrameAssetId', 'avatarFrame', 'avatar-frame'], ['bubbleAssetId', 'bubble', 'bubble']]) {
        if (person[field]) continue;
        const id = outfit?.[slot] || choose(assets.filter(asset => asset.library === library), random)?.assetId;
        if (id) person[field] = id;
    }
    return outfit;
}
export function outfitChatBackground(state, person) {
    const outfit = matchingOutfits(state, person)[0];
    return state.sharedResources?.imageLibraryAssets?.[outfit?.chatBackground]?.library === 'chat-background' ? outfit.chatBackground : '';
}
// 新导入的素材可能补齐当前聊天的外观。只读检查不得抽取随机套装。
export function needsScopeAppearance(state, scope) {
    const assets = state.sharedResources?.imageLibraryAssets;
    if (!assets) return false;
    const self = scope.selfProfile;
    if (!self.avatarFrameAssetId || !self.bubbleAssetId) {
        const available = Object.values(assets);
        if (!self.avatarFrameAssetId && available.some(asset => asset?.library === 'avatar-frame')) return true;
        if (!self.bubbleAssetId && available.some(asset => asset?.library === 'bubble')) return true;
    }
    if (!state.sharedResources.imageLibraryOutfits) return false;
    const needsProfile = person => !person.profileBackgroundAssetId
        && matchingOutfits(state, person).some(outfit => assets[outfit.profileBackground]);
    return needsProfile(self) || Object.values(scope.people).some(needsProfile)
        || Object.values(scope.conversations).some(c => c.kind === 'private' && !c.backgroundAssetId
            && outfitChatBackground(state, scope.people[c.personId] || {}));
}

export function fillScopeAppearance(state, scope, random) {
    assignPersonAppearance(state, scope.selfProfile, random);
    // Existing NPCs keep their frame and bubble choices, including empty slots.
    for (const person of Object.values(scope.people)) fillPersonProfileBackground(state, person, random);
    for (const conversation of Object.values(scope.conversations)) {
        if (conversation.kind === 'private' && !conversation.backgroundAssetId) conversation.backgroundAssetId = outfitChatBackground(state, scope.people[conversation.personId] || {});
    }
}
