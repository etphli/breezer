import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { sha256, withBuiltinBlocker } from '../script/breezer_filter_lists.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const startupBody = 'js/breezer-startup-body.js';
const storage = 'js/storage.js';
const engineVersion = 'Chrome/156.0.8078.47';
const { values } = parseArgs({ options: {
    wasm: { type: 'string' },
    output: { type: 'string' },
    browser: { type: 'string', default: join(homedir(), 'Applications/Breezer.app/Contents/MacOS/Breezer') },
    packaged: { type: 'boolean' },
    rounds: { type: 'string', default: '13' },
} });
const rounds = Number(values.rounds);
assert.ok(values.wasm && values.output && Number.isInteger(rounds) && rounds >= 5,
    'Required: --wasm RELEASE_MODULE --output NEW_DIRECTORY [--browser EXECUTABLE] [--packaged] [--rounds N]');

const wasm = resolve(values.wasm);
const output = resolve(values.output);
const overlay = join(output, 'overlay');
const folder = join(overlay, 'third_party/ublock');
const fixtures = {
    mixed: [
        '! ad-blocking compiler fixture with non-ASCII text: café 广告 🦀',
        'ads.example', '||ads.example^', '0.0.0.0 a-b.ads.example',
        '127.0.0.1 123.ads.example', '012.ads.example', '123.ads.example',
        '@@||ads.example^$document', '||ads.example^$third-party',
        '||old.example^$badfilter', '||old.example^', '||old.example^',
        '||script.example^$script,redirect=noopjs',
        '||query.example^$removeparam=tracking', '/\\/pixel\\d+\\//',
        'example.com##.banner', 'example.com##a:has(>img):remove()',
        'example.com##+js(set, isAd, false)', 'example.com#@#+js(set, isAd, false)',
        '||broken.example^$fakeoption',
        '||joined. \\', '    example^', 'ads.example \\', '    $image',
        '||single.example^ \\', '||still-separate.example^',
        '||multi. \\', '    line. \\', '    example^',
        '    ads.example', 'ads.example ', '\tads.example', '\ufeffads.example',
        'ADS.example', 'xn--bcher-kva.example', 'bücher.example',
        '||mixed.广告^', 'ads.one\u2028ads.two', 'ads.one\u2029ads.two',
        'a.ex', 'a.b', 'a.12', 'a-.example', `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.example`, `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.example`,
        '!#if env_chromium', '||included.example^', '!#else',
        '||excluded.example^', '!#endif',
        '||last.example^',
    ].join('\n'),
    mixedEndings: '||first.example^\n0.0.0.0 ad.localhost\r\n||next.example^\n! tail\r||cr.example^\rads.example',
    onlyCR: '||first.example^\r0.0.0.0 ad.localhost\r||last.example^',
    pairWithCRLF: '||first.example^\r\n||second.example^\r\n',
    unpairedSurrogates: '! \ud800 and \udfff\n||after-surrogates.example^\n',
    empty: '',
};

function sampleRead(name) {
    return readFile(join(folder, name), 'utf8');
}

function stageOverlay() {
    const args = ['-B', join(root, 'script/apply_breezer_rust_compiler.py'), overlay, '--wasm', wasm];
    if (!values.packaged) execFileSync('python3', args);
    execFileSync('python3', [...args, '--check']);
}

function browserSetup(bridge, compile, { useWasmFrame = false, standalone = false } = {}) {
    // Existing documents keep their loaded CSP. Create a fresh local document
    // for the benchmark's Wasm constructor in the same browser process.
    const frame = useWasmFrame ? `
      const frame = document.createElement('iframe');
      const loaded = new Promise(resolve => frame.onload = resolve);
      frame.src = 'about:blank';
      document.body.append(frame);
      await loaded;
      const WebAssembly = frame.contentWindow.WebAssembly;
    ` : '';
    const modules = standalone ? [
        'storage.js', 'background.js', 'assets.js', 'static-filtering-parser.js', 'logger.js',
    ] : ['breezer-startup-body.js', 'text-utils.js', 'trusted-tokens.js', 'logger.js'];
    const context = standalone ? `
      const [, background, assets, parser, logger] = modules;
      const ub = background.default, logger8 = logger.default, io = assets.default;
      const {AstFilterParser, utils} = parser;
    ` : `
      const [m, text, tokens, logger] = modules;
      const ub = m.background.default, µb14 = ub, LineIterator3 = text.LineIterator;
      const {CompiledListWriter} = m.compiledIO, {AstFilterParser, utils} = m.parser;
      const static_net_filtering_default = m.net.default, static_ext_filtering_default = m.ext.default;
      const getTrustedTokens = tokens.getTrustedTokens, logger8 = logger.default, io = m.io.default;
    `;
    return "(async()=>{" + frame + bridge + "\n"
      + "const start = performance.now();"
      + "const probe = breezerCompileHostnames(\"||probe.example^\");"
      + "const initMs = performance.now() - start;"
      + "const modules = await Promise.all(" + JSON.stringify(modules)
      + ".map(name => import(chrome.runtime.getURL('js/' + name))));"
      + context
      + "const compile = " + compile + ";\n"
      + "const countFast = raw => breezerCompileHostnames(utils.preparser.prune(raw, vAPI.webextFlavor.env))?.records.length ?? 0;"
      + "return {ub, compile, countFast, AstFilterParser, logger8, io, state: () => breezerRawCompiler, initMs, probe};"
      + "})()";
}

async function prepareMeasurements({ ub, compile, countFast, AstFilterParser, logger8, io, state, initMs, probe }, fixtures, usePackagedCompiler) {
    if (probe?.records.length !== 1) throw new Error('Benchmark Wasm constructor did not compile the preflight hostname');
    if (ub.hiddenSettings.disableWebAssembly === true) throw new Error('Wasm disabled in benchmark profile');
    if (!vAPI.webextFlavor.env.includes('chromium')) throw new Error('Compiler missing Chromium environment');
    io.updateStop();
    const registry = await fetch(chrome.runtime.getURL('assets/assets.json')).then(r => r.json());
    const candidate = compile.bind(ub);
    const disabled = compile.bind({
        systemSettings: ub.systemSettings,
        hiddenSettings: { ...ub.hiddenSettings, disableWebAssembly: true },
    });
    const original = usePackagedCompiler ? disabled : ub.compileFilters.bind(ub);
    let packagedWasmVerified = false;
    if (usePackagedCompiler) {
        const raw = '||breezer-compiler-probe.example^';
        const parse = AstFilterParser.prototype.parse;
        let parses = 0;
        AstFilterParser.prototype.parse = function(line) {
            if (line === raw) parses++;
            return parse.apply(this, arguments);
        };
        try {
            const expected = original(raw);
            if (parses !== 1) throw new Error('JavaScript control did not parse the canonical probe');
            parses = 0;
            const observed = candidate(raw);
            if (parses !== 0 || observed !== expected) {
                throw new Error('The packaged compiler did not compile the canonical probe through Wasm');
            }
            packagedWasmVerified = true;
        } finally {
            AstFilterParser.prototype.parse = parse;
        }
    }
    const packaged = [];
    for (const [assetKey, item] of Object.entries(registry)) {
        const urls = [item.contentURL].flat().filter(u => typeof u === 'string' && u.startsWith('assets/'));
        if (item.content !== 'filters' || urls.length === 0) continue;
        let raw;
        for (const url of urls) {
            raw = await io.fetchFilterList(url);
            if (raw.content) break;
        }
        if (!raw?.content) throw new Error('Could not fetch packaged list ' + assetKey);
        packaged.push({ assetKey, raw: raw.content, trustedSource: ub.isTrustedList(assetKey) });
    }
    const corpus = [...packaged, ...Object.entries(fixtures).flatMap(([name, raw]) =>
        [false, true].map(trustedSource => ({ assetKey: name, raw, trustedSource, fixture: true })))];
    const encoder = new TextEncoder();
    const sha = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))]
        .map(n => n.toString(16).padStart(2, '0')).join('');
    function withDiagnostics(fn, raw, details) {
        const save = logger8.writeOne, diagnostics = [];
        logger8.writeOne = entry => diagnostics.push(entry);
        try {
            return { content: fn(raw, details), diagnostics: JSON.stringify(diagnostics) };
        } finally {
            logger8.writeOne = save;
        }
    }
    const results = [];
    for (const { assetKey, raw, trustedSource, fixture } of corpus) {
        const details = { assetKey, trustedSource };
        const baseline = withDiagnostics(original, raw, details);
        const fast = withDiagnostics(candidate, raw, details);
        if (baseline.content !== fast.content || baseline.diagnostics !== fast.diagnostics) {
            const limit = Math.min(baseline.content.length, fast.content.length);
            let line = 0;
            while (line < limit && baseline.content[line] === fast.content[line]) line++;
            throw new Error(JSON.stringify({
                assetKey, trustedSource, firstDifferentCodeUnit: line,
                javascript: baseline.content.slice(line, line + 180),
                wasm: fast.content.slice(line, line + 180),
                diagnosticsEqual: baseline.diagnostics === fast.diagnostics,
            }));
        }
        if (fixture && JSON.stringify(withDiagnostics(disabled, raw, details)) !== JSON.stringify(baseline)) {
            throw new Error('disableWebAssembly fallback differs for ' + assetKey);
        }
        const records = countFast(raw);
        if (assetKey === 'mixed' && records === 0) throw new Error('Fixture skipped Wasm');
        results.push({
            assetKey, trustedSource, fixture: fixture === true, acceptedByRust: records,
            rawBytes: encoder.encode(raw).length, rawSha256: await sha(raw),
            compiledBytes: encoder.encode(baseline.content).length, compiledSha256: await sha(baseline.content),
            diagnostics: JSON.parse(baseline.diagnostics).length,
        });
    }

    if (state() === null || state() === undefined) throw new Error('Wasm runtime inactive');
    const exact = {
        cases: results, packagedWasmVerified, initMs, wasmMemoryBytes: state().memory.buffer.byteLength,
        compiledMagic: ub.systemSettings.compiledMagic, environment: vAPI.webextFlavor.env,
    };

    function time(rounds) {
        function duration(fn, raw, details) {
            const start = performance.now();
            fn(raw, details);
            return performance.now() - start;
        }
        const paired = packaged.map(() => []);
        for (let iteration = -3; iteration < rounds; iteration++) {
            for (let i = 0; i < packaged.length; i++) {
                const index = (i + iteration + packaged.length) % packaged.length;
                const { assetKey, raw, trustedSource } = packaged[index];
                const details = { assetKey, trustedSource };
                let js, wasm;
                if ((index + iteration) % 2 === 0) {
                    js = duration(original, raw, details);
                    wasm = duration(candidate, raw, details);
                } else {
                    wasm = duration(candidate, raw, details);
                    js = duration(original, raw, details);
                }
                if (iteration >= 0) paired[index].push({ js, wasm });
            }
        }
        return paired;
    }
    return { exact, time };
}

function median(values) {
    const sorted = [...values].sort((left, right) => left - right);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function summarize(samples) {
    const jsMedianMs = median(samples.map(({ js }) => js));
    const wasmMedianMs = median(samples.map(({ wasm }) => wasm));
    const pairedMedianDeltaMs = median(samples.map(({ js, wasm }) => wasm - js));
    return { jsMedianMs, wasmMedianMs, medianChangePercent: jsMedianMs ? (wasmMedianMs / jsMedianMs - 1) * 100 : null, pairedMedianDeltaMs };
}

await mkdir(output);
try {
    const result = await withBuiltinBlocker({
        browser: resolve(values.browser), engineVersion,
        onLaunch: ({ pid, profile }) => writeFile(join(output, 'disposable-session.json'), JSON.stringify({ pid, profile }) + '\n'),
    },
        async ({ cdp, session, browserVersion }) => {
            assert.equal(browserVersion.product, engineVersion);
            const packaged = await cdp.evaluate(session, `(async () => {
                const read = async name => {
                    const response = await fetch(chrome.runtime.getURL(name));
                    if (!response.ok) throw new Error('Missing ' + name);
                    return response.text();
                };
                const startup = await read(${JSON.stringify(startupBody)}).catch(() => '');
                const name = startup ? ${JSON.stringify(startupBody)} : ${JSON.stringify(storage)};
                return { [name]: startup || await read(name), 'js/vapi-background.js': await read('js/vapi-background.js'),
                    'manifest.json': await read('manifest.json') };
            })()`);
            const standalone = Object.hasOwn(packaged, storage);
            assert.ok(values.packaged || !standalone, 'Use --packaged with the standard blocker layout.');
            await mkdir(join(folder, 'js'), { recursive: true });
            for (const [name, body] of Object.entries(packaged)) await writeFile(join(folder, name), body);
            stageOverlay();

            const source = await sampleRead(standalone ? storage : startupBody);
            execFileSync(process.execPath, ['--check', '--input-type=module'], { input: source });
            const bridgeStart = '// Breezer experimental Rust raw compiler\n';
            const bridgeEnd = '// End Breezer experimental Rust raw compiler\n';
            const fnStart = 'µb14.compileFilters = ';
            const fnEnd = ';\nµb14.applyCompiledFilters = ';
            const start = source.indexOf(bridgeStart) + bridgeStart.length;
            const end = source.indexOf(bridgeEnd);
            assert.ok(start < end);
            const bridge = source.slice(start, end);
            assert.ok(values.packaged || (source.includes(fnStart) && source.includes(fnEnd)));
            const compile = values.packaged ? 'ub.compileFilters' :
                source.slice(source.indexOf(fnStart, end) + fnStart.length, source.indexOf(fnEnd, end));
            let cspFallback;
            if (values.packaged) {
                assert.deepEqual(await cdp.evaluate(session, '({ csp: chrome.runtime.getManifest().content_security_policy, canWasm: vAPI.canWASM })'), {
                    csp: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'", canWasm: false,
                });
            } else {
                const setup = browserSetup(bridge, compile);
                const fallbackProbe = "(" + setup + ").then(({ub,compile,countFast,state})=>{"
                    + "const raw='||fallback.example^';return {same:compile.call(ub,raw)===ub.compileFilters(raw),"
                    + "matched:countFast(raw),unavailable:state()===null,canWasm:vAPI.canWASM,"
                    + "csp:chrome.runtime.getManifest().content_security_policy}})";
                const cspTest = await cdp.send('Runtime.evaluate', {
                    expression: fallbackProbe, allowUnsafeEvalBlockedByCSP: false, awaitPromise: true, returnByValue: true,
                }, session);
                assert.equal(cspTest.exceptionDetails, undefined);
                cspFallback = cspTest.result.value;
                assert.deepEqual(cspFallback, {
                    same: true, matched: 0, unavailable: true, canWasm: false,
                    csp: "script-src 'self'; object-src 'self'",
                });
                // The stock test needs a fresh document for its Wasm constructor.
                await cdp.send('Page.setBypassCSP', { enabled: true }, session);
            }
            const prepare = "(" + browserSetup(bridge, compile, { useWasmFrame: !values.packaged, standalone }) + ").then(api=>("
                + prepareMeasurements.toString() + ")(api," + JSON.stringify(fixtures) + "," + Boolean(values.packaged) + "))"
                + ".then(result=>(globalThis.breezerCompilerMeasurement = result).exact)";
            const evaluate = async expression => {
                const response = await cdp.send('Runtime.evaluate', {
                    expression, allowUnsafeEvalBlockedByCSP: false, awaitPromise: true, returnByValue: true,
                }, session, 60000);
                if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
                return response.result.value;
            };
            try {
                const exact = await evaluate(prepare);
                assert.ok(exact.cases.filter(({ fixture }) => !fixture).length >= 11, 'Missing packaged filter lists');
                const bytes = await readFile(wasm);
                const verification = {
                    browserVersion, cspFallback, usePackagedCompiler: Boolean(values.packaged), wasmBytes: bytes.length,
                    wasmSha256: sha256(bytes), ...exact,
                };
                await writeFile(join(output, 'exact-output.json'), JSON.stringify(verification, null, 2) + '\n');
                const loadBeforeTiming = loadavg();
                const samples = await evaluate('breezerCompilerMeasurement.time(' + rounds + ')');
                const loadAfterTiming = loadavg();
                const totals = Array.from({ length: rounds }, (_, index) => samples.reduce((sum, list) => ({
                    js: sum.js + list[index].js, wasm: sum.wasm + list[index].wasm,
                }), { js: 0, wasm: 0 }));
                const report = {
                    ...verification, rounds, warmups: 3, loadBeforeTiming, loadAfterTiming,
                    samples, aggregate: summarize(totals),
                    perList: samples.map((list, index) => ({
                        assetKey: exact.cases[index].assetKey, ...summarize(list),
                    })),
                };
                await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
                return report;
            } catch (error) {
                await writeFile(join(output, 'verification-failure.txt'), String(error.stack));
                throw error;
            } finally {
                if (!values.packaged) await cdp.send('Page.setBypassCSP', { enabled: false }, session);
            }
        });
    console.table(result.perList);
    console.log(JSON.stringify({ output, cases: result.cases.length, aggregate: result.aggregate }, null, 2));
} catch (error) {
    await writeFile(join(output, 'failure.txt'), String(error.stack));
    console.error(error.stack);
    process.exitCode = 1;
}
