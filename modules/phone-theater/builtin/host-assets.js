import { getPhoneSettings, savePhoneSetting, flushPhoneSettingsSave, waitForPhoneSettingsSave } from '../../settings.js';
import { getQQV2Facade } from '../../qq-v2/runtime/default-runtime.js';

/** Persistent appearance assets use the existing Blob codec; never the cache or workshop. */
export function createBuiltinTheaterAssets({
    chatScope,
    isCurrent,
    signal,
    getSettings = getPhoneSettings,
    facade = getQQV2Facade(),
}) {
    const leases = new Set();
    const renders = new Map();
    const renderLeases = new Map();
    const slotAssetIds = new Map();
    let pendingContacts = null;
    let aborted = Boolean(signal?.aborted);
    let pendingSave = Promise.resolve();
    const release = leaseId => {
        if (!leaseId) return;
        void facade?.intent?.releaseMediaRender?.({ leaseId }).catch(() => {});
    };
    const cleanupAll = () => {
        aborted = true;
        leases.forEach(release);
        leases.clear();
        renders.clear();
        renderLeases.clear();
        slotAssetIds.clear();
        pendingContacts = null;
    };
    signal?.addEventListener('abort', cleanupAll, { once: true });

    const releaseUnusedAsset = (assetId) => {
        if (!assetId) return;
        for (const activeAssetId of slotAssetIds.values()) {
            if (activeAssetId === assetId) return;
        }
        renders.delete(assetId);
        const leaseId = renderLeases.get(assetId);
        if (leaseId) {
            renderLeases.delete(assetId);
            leases.delete(leaseId);
            release(leaseId);
        }
    };

    const getRender = (assetId) => {
        if (!assetId || aborted || !isCurrent()) return Promise.resolve('');
        if (renders.has(assetId)) return renders.get(assetId);
        const promise = (async () => {
            const result = await facade?.query?.mediaRender?.({ assetId });
            const render = result?.render;
            if (!render?.url) {
                if (renders.get(assetId) === promise) renders.delete(assetId);
                return '';
            }
            if (aborted || !isCurrent() || renders.get(assetId) !== promise) {
                release(render.leaseId);
                return '';
            }
            if (render.leaseId) {
                leases.add(render.leaseId);
                renderLeases.set(assetId, render.leaseId);
            }
            return render.url;
        })().catch(() => {
            if (renders.get(assetId) === promise) renders.delete(assetId);
            return '';
        });
        renders.set(assetId, promise);
        return promise;
    };

    const resolveSlotRender = async (slot, rawAssetId) => {
        const nextAssetId = String(rawAssetId || '').trim();
        const prevAssetId = slotAssetIds.get(slot) || '';
        if (nextAssetId) {
            slotAssetIds.set(slot, nextAssetId);
        } else {
            slotAssetIds.delete(slot);
        }
        const url = nextAssetId ? await getRender(nextAssetId) : '';
        if (prevAssetId && prevAssetId !== nextAssetId) {
            releaseUnusedAsset(prevAssetId);
        }
        if (!url && slotAssetIds.get(slot) === nextAssetId) {
            slotAssetIds.delete(slot);
        }
        return url;
    };

    const loadContacts = () => {
        if (pendingContacts) return pendingContacts;
        const request = Promise.resolve(facade?.query?.conversations?.({ kind: 'private' })).then((result) => {
            const byName = new Map();
            for (const person of result?.conversations || []) {
                if (person.kind !== 'private') continue;
                const formalName = String(person.formalName ?? '').normalize('NFKC').trim();
                if (!formalName) continue;
                byName.set(formalName, byName.has(formalName) ? null : person);
            }
            return byName;
        }).finally(() => {
            if (pendingContacts === request) pendingContacts = null;
        });
        pendingContacts = request;
        return request;
    };

    const getUrl = (slot) => (async () => {
        if (typeof slot !== 'string' || !slot || aborted || !isCurrent()) return '';
        if (slot === 'protagonist-avatar') {
            const [profile, context] = await Promise.all([
                facade?.query?.currentProfile?.(),
                facade?.query?.currentContext?.(),
            ]);
            const custom = await resolveSlotRender(slot, profile?.profile?.avatarAssetId);
            const fallback = context?.context?.user?.avatar || '';
            return custom || (fallback && !fallback.includes('/') ? '/User Avatars/' + encodeURIComponent(fallback) : fallback);
        }
        const prefix = 'character-avatar-';
        if (!slot.startsWith(prefix)) return '';
        const name = decodeURIComponent(slot.slice(prefix.length)).normalize('NFKC').trim();
        if (!name) return '';
        const person = (await loadContacts()).get(name);
        return resolveSlotRender(slot, person?.avatarAssetId);
    })().catch(() => '');
    return {
        presetAssets: {getUrl},
        profile: {
            get: (key, fallback='') => getSettings()?.theaterProfiles?.[chatScope]?.[key] || fallback,
            set(key,value) {
                const run = async () => {
                    if(!isCurrent() || !chatScope) throw new Error('当前聊天已改变，未保存外观');
                    if(!['name','signature','background','avatar'].includes(key)) throw new Error('未知广场外观项');
                    const profiles=getPhoneSettings().theaterProfiles || {};
                    if(!Object.hasOwn(profiles,chatScope) && Object.keys(profiles).length >= 100) throw new Error('广场外观最多保存 100 个聊天');
                    const next={...profiles,[chatScope]:{...profiles[chatScope],[key]:String(value).slice(0,key === 'name' || key === 'signature' ? 500 : 12*1024*1024)}};
                    if(!savePhoneSetting('theaterProfiles',next) || !flushPhoneSettingsSave() || !await waitForPhoneSettingsSave()) {
                        savePhoneSetting('theaterProfiles',profiles); throw new Error('外观保存失败，未覆盖原外观');
                    }
                };
                const result=pendingSave.then(run); pendingSave=result.catch(()=>{}); return result;
            },
        },
        async importImage(file) {
            if(!(file instanceof Blob) || !['image/png','image/jpeg','image/webp','image/gif'].includes(file.type) || file.size === 0 || file.size > 8*1024*1024) throw new Error('请选择不超过 8 MB 的 PNG、JPEG、WebP 或 GIF 图片');
            return new Promise((resolve,reject) => {
                const reader=new FileReader();
                const abort=()=>reader.abort(); signal.addEventListener('abort',abort,{once:true});
                reader.onload=()=>{signal.removeEventListener('abort',abort); isCurrent() ? resolve(String(reader.result)) : reject(new Error('页面已关闭'));};
                reader.onerror=reader.onabort=()=>{signal.removeEventListener('abort',abort);reject(new Error('图片读取失败或已取消'));};
                reader.readAsDataURL(file);
            });
        },
    };
}
