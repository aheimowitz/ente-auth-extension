// Compile source in memory and inject browser/API mocks. This is a test loader,
// not an OS sandbox; no production background entrypoint is imported.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { webcrypto } = require("node:crypto");
const root = path.resolve(process.env.SECURITY_SOURCE_ROOT || path.join(__dirname, "../.."));

exports.createLoader = (mocks = {}, globals = {}) => {
    const modules = new Map();
    const load = (relative) => {
        const filename = path.resolve(root, relative);
        if (modules.has(filename)) return modules.get(filename).exports;
        if (filename.endsWith(".json")) return JSON.parse(fs.readFileSync(filename, "utf8"));
        const module = { exports: {} };
        modules.set(filename, module);
        const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
            fileName: filename,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021, esModuleInterop: true, resolveJsonModule: true, jsx: ts.JsxEmit.ReactJSX },
        }).outputText;
        const requireMock = (specifier) => {
            if (Object.hasOwn(mocks, specifier)) return mocks[specifier];
            let target;
            if (specifier.startsWith("@shared/")) target = path.join(root, "src/shared", specifier.slice(8));
            else if (specifier.startsWith(".")) target = path.resolve(path.dirname(filename), specifier);
            else throw new Error(`Unmocked dependency: ${specifier}`);
            if (!path.extname(target)) target += ".ts";
            return load(target);
        };
        vm.runInNewContext(output, {
            module, exports: module.exports, require: requireMock,
            URL, URLSearchParams, TextEncoder, TextDecoder, Buffer, crypto: webcrypto,
            console: { log() {}, warn() {}, error() {} },
            ...globals,
        }, { filename, timeout: 1000 });
        return module.exports;
    };
    return load;
};

exports.deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};
