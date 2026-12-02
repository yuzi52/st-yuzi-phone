import { t } from '../../i18n/index.js';
import { showSettingsSheet } from '../../settings-app/ui/settings-layer.js';

/** Keep one preview per room; an unrelated table refresh should not dismiss its reader. */
export function createLiveStoryCard(root, signal) {
    const card = document.createElement('section');
    card.className = 'yuzi-theater-live-stage-summary';
    card.innerHTML = `<div class="yuzi-theater-live-story-head"><span>${t('本场剧情')}</span>
        <button type="button" hidden aria-haspopup="dialog" aria-expanded="false" aria-label="${t('阅读本场剧情全文')}">${t('全文')} <span aria-hidden="true">›</span></button>
        </div><p class="yuzi-theater-live-story-excerpt"></p>`;
    const excerpt = card.querySelector('p');
    const more = card.querySelector('button');
    let reader = null;

    const measure = () => {
        more.hidden = excerpt.scrollHeight <= excerpt.clientHeight + 1;
        if (more.hidden) reader?.close();
    };
    const resize = new ResizeObserver(measure);
    resize.observe(excerpt);
    document.fonts?.addEventListener('loadingdone', measure, { signal });
    signal.addEventListener('abort', () => { resize.disconnect(); reader?.close(); }, { once: true });

    more.addEventListener('click', () => {
        if (more.hidden || reader) return;
        reader = showSettingsSheet({
            container: root, className: 'yuzi-theater-live-story-reader', title: t('本场剧情'), doneText: t('收起'),
            onClose: () => { reader = null; more.setAttribute('aria-expanded', 'false'); },
        });
        if (!reader) return;
        const body = reader.overlay.querySelector('.phone-ios-sheet-body');
        body.textContent = excerpt.textContent;
        body.tabIndex = 0;
        more.setAttribute('aria-expanded', 'true');
    }, { signal });

    return (titlePanel, text = '') => {
        if (excerpt.textContent !== text) {
            reader?.close();
            excerpt.textContent = text;
        }
        titlePanel?.after(card);
        measure();
    };
}
