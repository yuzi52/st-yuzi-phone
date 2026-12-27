const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = process.cwd();
const SCRIPTS_DIR = path.join(ROOT, 'scripts');
const CHECK_SCRIPT_PATTERN = /^check-.*\.cjs$/i;

function listCheckScripts() {
    if (!fs.existsSync(SCRIPTS_DIR)) {
        return [];
    }

    return fs.readdirSync(SCRIPTS_DIR)
        .filter((name) => CHECK_SCRIPT_PATTERN.test(name))
        .sort((a, b) => a.localeCompare(b, 'en'));
}

function runCheckScript(scriptName) {
    const scriptPath = path.join(SCRIPTS_DIR, scriptName);
    return new Promise((resolve) => {
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            resolve(result);
        };

        const child = spawn(process.execPath, [scriptPath], {
            cwd: ROOT,
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        const stdoutChunks = [];
        const stderrChunks = [];

        if (child.stdout) {
            child.stdout.setEncoding('utf8');
            child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
        }
        if (child.stderr) {
            child.stderr.setEncoding('utf8');
            child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
        }

        child.once('error', (error) => {
            finish({
                scriptName,
                status: 1,
                stdout: stdoutChunks.join('').trim(),
                stderr: stderrChunks.join('').trim(),
                error,
            });
        });

        child.once('close', (code) => {
            finish({
                scriptName,
                status: Number.isInteger(code) ? code : 1,
                stdout: stdoutChunks.join('').trim(),
                stderr: stderrChunks.join('').trim(),
                error: null,
            });
        });
    });
}

async function runWithConcurrency(items, concurrency, worker) {
    const results = new Array(items.length);
    let nextIndex = 0;

    async function runWorker() {
        while (nextIndex < items.length) {
            const currentIndex = nextIndex;
            nextIndex += 1;
            results[currentIndex] = await worker(items[currentIndex], currentIndex);
        }
    }

    const workerCount = Math.min(Math.max(1, concurrency), items.length);
    await Promise.all(Array.from({ length: workerCount }, runWorker));
    return results;
}

function printResult(result) {
    const prefix = result.status === 0 ? '[PASS]' : '[FAIL]';
    console.log(`${prefix} ${result.scriptName}`);

    if (result.stdout) {
        console.log(result.stdout);
    }
    if (result.stderr) {
        console.error(result.stderr);
    }
    if (result.error) {
        console.error(result.error);
    }
}

async function runContractChecks({ requireChecks = false } = {}) {
    try {
        const scripts = listCheckScripts();
        if (scripts.length === 0) {
            console.log('[run-contract-checks] 未找到任何 check-*.cjs 脚本');
            if (requireChecks) process.exitCode = 1;
            return;
        }

        console.log(`[run-contract-checks] 共发现 ${scripts.length} 个 contract 检查脚本`);

        const concurrency = Math.max(
            2,
            Math.min(typeof os.availableParallelism === 'function' ? os.availableParallelism() : (os.cpus().length || 4), 4),
        );
        const results = await runWithConcurrency(scripts, concurrency, runCheckScript);
        results.forEach(printResult);

        const failed = results.filter((item) => item.status !== 0);
        console.log(`[run-contract-checks] 完成：成功 ${results.length - failed.length} 个，失败 ${failed.length} 个`);

        if (failed.length > 0) {
            console.error('[run-contract-checks] 失败脚本：');
            failed.forEach((item) => {
                console.error(`- ${item.scriptName}`);
            });
            process.exitCode = 1;
        }
    } catch (error) {
        console.error('[run-contract-checks] 执行失败：');
        console.error(error);
        process.exitCode = 1;
    }
}

module.exports = { runContractChecks };
if (require.main === module) runContractChecks();
