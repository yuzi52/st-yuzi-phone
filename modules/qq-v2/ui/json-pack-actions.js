import { downloadTextFile } from '../../settings-app/services/media-upload.js';

export { pickJsonPackFile } from '../../utils/json-file-picker.js';

export function downloadJsonPack(filename, pack) {
    downloadTextFile(
        filename,
        JSON.stringify(pack, null, 2),
        'application/json',
    );
}
