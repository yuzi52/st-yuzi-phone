import { getSheetKeys } from '../phone-core/data-api.js';

function normalizeText(value) {
    return String(value ?? '').trim();
}

function normalizeName(value) {
    return normalizeText(value)
        .normalize('NFKC')
        .replace(/\s+/gu, ' ')
        .toLocaleLowerCase();
}

function buildTable(rawData, sheetKey, orderIndex) {
    const sheet = rawData[sheetKey];
    const content = Array.isArray(sheet?.content) ? sheet.content : [];
    const headerRow = Array.isArray(content[0]) ? content[0] : null;
    const headers = headerRow
        ? headerRow.map((header, columnIndex) => {
            const rawName = normalizeText(header);
            return {
                columnIndex,
                rawName,
                displayName: rawName || `列${columnIndex + 1}`,
            };
        })
        : [];

    return {
        sheetKey,
        tableName: normalizeText(sheet?.name) || sheetKey,
        orderIndex,
        status: headerRow ? 'available' : 'missing_header_row',
        headers,
        rowCount: headerRow ? Math.max(0, content.length - 1) : 0,
    };
}

function normalizeSavedColumn(column) {
    const columnIndex = Number.isInteger(column?.columnIndex) && column.columnIndex >= 0
        ? column.columnIndex
        : -1;
    return {
        columnIndex,
        headerSnapshot: normalizeText(column?.headerSnapshot),
    };
}

function buildMissingColumn(column) {
    const normalized = normalizeSavedColumn(column);
    return {
        ...normalized,
        currentHeader: '',
        status: 'missing',
    };
}

function resolveSavedColumn(table, savedColumn) {
    const normalized = normalizeSavedColumn(savedColumn);
    const directHeader = table.headers[normalized.columnIndex];
    if (
        directHeader
        && (
            !normalized.headerSnapshot
            || directHeader.rawName === normalized.headerSnapshot
        )
    ) {
        return {
            columnIndex: directHeader.columnIndex,
            headerSnapshot: normalized.headerSnapshot || directHeader.rawName,
            currentHeader: directHeader.rawName,
            status: 'available',
        };
    }

    return buildMissingColumn(normalized);
}

function resolveMapping(savedMapping, tableBySheetKey) {
    const mappingId = normalizeText(savedMapping?.mappingId || savedMapping?.id);
    const sheetKey = normalizeText(savedMapping?.sheetKey);
    const tableNameSnapshot = normalizeText(savedMapping?.tableNameSnapshot);
    const savedPromptColumns = Array.isArray(savedMapping?.promptColumns)
        ? savedMapping.promptColumns
        : [];
    const table = tableBySheetKey.get(sheetKey);

    if (!table) {
        return {
            mappingId,
            sheetKey,
            tableName: tableNameSnapshot || sheetKey,
            tableNameSnapshot,
            nameColumn: buildMissingColumn(savedMapping?.nameColumn),
            promptColumns: savedPromptColumns.map(buildMissingColumn),
            status: 'missing_sheet',
            missingFields: [{ kind: 'sheet', sheetKey }],
        };
    }

    const nameColumn = resolveSavedColumn(table, savedMapping?.nameColumn);
    const promptColumns = savedPromptColumns.map(column => resolveSavedColumn(table, column));
    const missingPromptColumns = promptColumns
        .filter(column => column.status !== 'available')
        .map(column => ({
            kind: 'prompt_column',
            columnIndex: column.columnIndex,
            headerSnapshot: column.headerSnapshot,
        }));
    const missingFields = nameColumn.status === 'available'
        ? missingPromptColumns
        : [{
            kind: 'name_column',
            columnIndex: nameColumn.columnIndex,
            headerSnapshot: nameColumn.headerSnapshot,
        }, ...missingPromptColumns];
    let status = 'available';
    if (table.status === 'missing_header_row') status = 'missing_header_row';
    else if (nameColumn.status !== 'available') status = 'missing_name_column';
    else if (missingPromptColumns.length > 0) status = 'partially_missing_prompt_columns';

    return {
        mappingId,
        sheetKey,
        tableName: table.tableName,
        tableNameSnapshot,
        nameColumn,
        promptColumns,
        status,
        missingFields,
    };
}

export function buildCharacterMappingModel(rawData, savedMappings = []) {
    const safeRawData = rawData && typeof rawData === 'object' && !Array.isArray(rawData)
        ? rawData
        : {};
    const tables = getSheetKeys(safeRawData)
        .map((sheetKey, orderIndex) => buildTable(safeRawData, sheetKey, orderIndex));
    const tableBySheetKey = new Map(tables.map(table => [table.sheetKey, table]));

    return {
        tables,
        resolvedMappings: Array.isArray(savedMappings)
            ? savedMappings.map(mapping => resolveMapping(mapping, tableBySheetKey))
            : [],
    };
}

function splitExplicitNames(explicitNames) {
    const source = Array.isArray(explicitNames) ? explicitNames : [explicitNames];
    const names = source
        .flatMap(value => String(value ?? '').split(/[;；]/u))
        .map(normalizeText)
        .filter(Boolean);
    const seen = new Set();
    return names.filter((name) => {
        const key = normalizeName(name);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function normalizePromptPart(value) {
    if (
        value === null
        || value === undefined
        || (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
    ) {
        return '';
    }
    return normalizeText(value);
}

function indexCharacters(rawData, resolvedMappings, requestedKeys) {
    const characters = new Map();
    if (requestedKeys?.size === 0) return characters;
    for (const mapping of resolvedMappings) {
        if (mapping.nameColumn.status !== 'available') continue;
        const content = rawData[mapping.sheetKey].content;
        for (let index = 1; index < content.length; index += 1) {
            const row = content[index];
            if (!Array.isArray(row)) continue;
            const name = normalizeText(row[mapping.nameColumn.columnIndex]);
            const key = normalizeName(name);
            if (!key || characters.has(key) || (requestedKeys && !requestedKeys.has(key))) continue;
            characters.set(key, { name, mapping, row, rowIndex: index - 1 });
            if (characters.size === requestedKeys?.size) return characters;
        }
    }
    return characters;
}

function resolveCharacter(name, match, source) {
    if (!match) return {
        name,
        source,
        matched: false,
        mappingId: '',
        sheetKey: '',
        rowIndex: -1,
        promptParts: [],
    };
    const { mapping, row, rowIndex } = match;
    const indexes = new Set(mapping.promptColumns.filter(column => column.status === 'available').map(column => column.columnIndex));
    return {
        name,
        source,
        matched: true,
        mappingId: mapping.mappingId,
        sheetKey: mapping.sheetKey,
        rowIndex,
        promptParts: [...indexes].sort((a, b) => a - b).map(index => normalizePromptPart(row[index])).filter(Boolean),
    };
}

function scanDescriptionKeys(description, charactersByName, excludedKeys) {
    const matches = [];

    for (const key of charactersByName.keys()) {
        let fromIndex = 0;
        while (fromIndex <= description.length - key.length) {
            const index = description.indexOf(key, fromIndex);
            if (index < 0) break;
            fromIndex = index + key.length;
            matches.push({ key, index, end: fromIndex });
        }
    }

    matches.sort((left, right) => {
        if (left.index !== right.index) return left.index - right.index;
        return right.key.length - left.key.length;
    });

    const selected = [];
    const selectedKeys = new Set(excludedKeys);
    let lastEnd = 0;
    for (const match of matches) {
        if (match.index < lastEnd) continue;
        lastEnd = match.end;
        if (selectedKeys.has(match.key)) continue;
        selected.push(match.key);
        selectedKeys.add(match.key);
    }
    return selected;
}

export function composeCharacterImagePrompt({
    rawData,
    mappings,
    explicitNames,
    description,
    scanDescription = true,
} = {}) {
    const safeRawData = rawData && typeof rawData === 'object' && !Array.isArray(rawData)
        ? rawData
        : {};
    const model = buildCharacterMappingModel(safeRawData, mappings);
    const names = splitExplicitNames(explicitNames);
    const explicitKeys = new Set(names.map(normalizeName));
    const scanText = scanDescription ? normalizeName(description) : '';
    const charactersByName = indexCharacters(safeRawData, model.resolvedMappings, scanText ? null : explicitKeys);
    const scannedKeys = scanText
        ? scanDescriptionKeys(scanText, charactersByName, explicitKeys)
        : [];
    const characters = [
        ...names.map(name => resolveCharacter(name, charactersByName.get(normalizeName(name)), 'explicit')),
        ...scannedKeys.map(key => {
            const match = charactersByName.get(key);
            return resolveCharacter(match.name, match, 'description');
        }),
    ];
    const promptParts = characters.flatMap(character => [character.name, ...character.promptParts]);
    const safeDescription = normalizeText(description);
    if (safeDescription) promptParts.push(safeDescription);

    return {
        prompt: promptParts.join('，'),
        characters,
        unmatchedNames: characters
            .filter(character => !character.matched)
            .map(character => character.name),
        mappingDiagnostics: model.resolvedMappings
            .filter(mapping => mapping.status !== 'available')
            .map(mapping => ({
                mappingId: mapping.mappingId,
                sheetKey: mapping.sheetKey,
                status: mapping.status,
                missingFields: mapping.missingFields.map(field => ({ ...field })),
            })),
    };
}
