// ==UserScript==
// @name         智慧树考试答案采集与题库合并
// @namespace    https://github.com/LumiCorn/Browser-Scripts
// @version      3.0.0
// @description  考试/作业页后台静默缓存「题干 + 选项 + 已选答案」，答完点「记录」一次性快照，可与现有 .bak 题库合并去重并导出新 .bak。v3 移除了所有网络拦截，只读 DOM，避免触发页面反作弊检测。
// @author       LumiCornX
// @match        *://*.zhihuishu.com/stuExamWeb.html*
// @match        *://onlineexamh5new.zhihuishu.com/*
// @run-at       document-idle
// @downloadURL  https://cdn.jsdelivr.net/gh/LumiCorn/Browser-Scripts@main/ZhiHuiShu-Exam-Answer-Merger/zhihuishu-exam-answer-merger.user.js
// @updateURL    https://cdn.jsdelivr.net/gh/LumiCorn/Browser-Scripts@main/ZhiHuiShu-Exam-Answer-Merger/zhihuishu-exam-answer-merger.user.js
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_notification
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    /* ================================================================
     *  0. 常量
     * ================================================================ */

    const SCRIPT_VERSION = '3.0.0';
    const APP_NAME = '智慧树答案采集';
    const APP_ICON = '📥';
    const PREFIX = 'zheam';
    const el = (n) => `${PREFIX}-${n}`;
    const id = (n) => `${PREFIX}${n.charAt(0).toUpperCase()}${n.slice(1)}`;

    // .bak 加密参数（与「爱问答助手」备份格式一致）
    const BAK_KEY = 'asdgdfghfghfghfg';
    const BAK_IV = '1234567890123456';

    // 智慧树题型 id -> .bak type
    //   1 单选 -> 0   2 多选 -> 1   14 判断 -> 3   9 阅读理解 -> 15
    const TYPE_MAP = { 1: '0', 2: '1', 14: '3', 9: '15' };
    const TYPE_NAME = { 0: '单选题', 1: '多选题', 2: '填空题', 3: '判断题', 15: '简答题' };

    const DEFAULTS = {
        autoScan: true,        // 后台静默扫描（只缓存，不写题库）
        scanIntervalSec: 0.3,  // 扫描间隔（秒）：题干没变化时开销极低
        mergeOverwrite: false, // 导出时是否用本次答案覆盖题库里已有的题
    };

    /* ================================================================
     *  1. GM API 兼容层
     * ================================================================ */

    const GM = (() => {
        const g = typeof globalThis !== 'undefined' ? globalThis : window;
        const memory = new Map();
        const call = (name, ...args) => {
            try {
                if (typeof g[name] === 'function') return g[name](...args);
                const camel = name.replace(/^GM_/, '');
                if (g.GM && typeof g.GM[camel] === 'function') return g.GM[camel](...args);
            } catch (e) { /* 降级 */ }
            return undefined;
        };
        const setValue = (k, v) => { const r = call('GM_setValue', k, v); if (r === undefined) memory.set(k, v); };
        const getValue = (k, fb) => {
            const r = call('GM_getValue', k, fb);
            if (r !== undefined) return r;
            return memory.has(k) ? memory.get(k) : fb;
        };
        const deleteValue = (k) => { call('GM_deleteValue', k); memory.delete(k); };
        const registerMenuCommand = (l, f) => call('GM_registerMenuCommand', l, f);
        const notification = (t, ti = APP_NAME) => call('GM_notification', t, ti);
        const pageWindow = (() => {
            try { if (typeof g.unsafeWindow !== 'undefined' && g.unsafeWindow) return g.unsafeWindow; } catch (e) { /* ignore */ }
            return window;
        })();
        return { setValue, getValue, deleteValue, registerMenuCommand, notification, pageWindow };
    })();

    function loadSettings() {
        const saved = GM.getValue('settings', {}) || {};
        return Object.assign({}, DEFAULTS, typeof saved === 'object' ? saved : {});
    }
    function saveSettings(next) { GM.setValue('settings', Object.assign({}, DEFAULTS, next)); }
    let settings = loadSettings();

    /* ================================================================
     *  2. 日志与 Toast
     * ================================================================ */

    const LOG_LIMIT = 150;
    const logEntries = [];
    const stamp = () => {
        const d = new Date();
        const p = (n) => String(n).padStart(2, '0');
        return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    };
    function log(text, level = 'info') {
        logEntries.push({ t: stamp(), text: String(text), level });
        if (logEntries.length > LOG_LIMIT) logEntries.shift();
        (level === 'error' ? console.error : console.log)(`[${APP_NAME}]`, text);
        renderLog();
    }
    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function renderLog() {
        const box = document.getElementById(id('logList'));
        if (!box) return;
        box.innerHTML = logEntries.map((e) =>
            `<div class="${el('log-item')} ${el(`log-${e.level}`)}" data-t="${e.t}">${escapeHtml(e.text)}</div>`).join('');
        box.scrollTop = box.scrollHeight;
    }
    function toast(message, level = 'info') {
        log(message, level);
        if (document.hidden) return;
        let stack = document.getElementById(id('toastStack'));
        if (!stack) {
            stack = document.createElement('div');
            stack.id = id('toastStack');
            stack.className = el('toast-stack');
            document.body.appendChild(stack);
        }
        const node = document.createElement('div');
        node.className = `${el('toast')} ${el(`toast-${level}`)}`;
        node.textContent = message;
        stack.appendChild(node);
        requestAnimationFrame(() => node.classList.add('show'));
        setTimeout(() => { node.classList.remove('show'); setTimeout(() => node.remove(), 300); }, 2600);
    }

    /* ================================================================
     *  3. 文本规范化
     * ================================================================ */

    function stripHtml(s) {
        if (!s) return '';
        let out = String(s);
        out = out.replace(/<br\s*\/?>/gi, '\n');
        out = out.replace(/<\/p>/gi, '\n');
        out = out.replace(/<[^>]*>/g, '');
        out = out.replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&amp;/gi, '&');
        return out;
    }

    function normalizeQuestion(s) {
        let t = stripHtml(s);
        t = t.replace(/\r\n?/g, '\n');
        t = t.replace(/[ \t\u00a0\u3000]+/g, ' ');
        t = t.replace(/\s*\n\s*/g, '\n');
        return t.trim();
    }

    // 去重指纹：抹掉空白与中英文标点，避免「（ ）」「（）」「&nbsp;」造成漏匹配
    function fingerprint(s) {
        return normalizeQuestion(s)
            .replace(/[\s\u00a0\u3000]/g, '')
            .replace(/[（）()【】\[\]{}<>《》"'“”‘’·、,，。.．;；:：!！?？\-—_~～]/g, '')
            .toLowerCase();
    }

    /* ================================================================
     *  4. AES-128-CBC（纯 JS，不依赖 CryptoJS / crypto.subtle）
     * ================================================================ */

    const AES = (() => {
        const SBOX = new Uint8Array(256);
        const INV = new Uint8Array(256);
        (function init() {
            let p = 1, q = 1;
            do {
                p = (p ^ ((p << 1) & 0xff) ^ ((p & 0x80) ? 0x1b : 0)) & 0xff;
                q ^= (q << 1) & 0xff; q ^= (q << 2) & 0xff; q ^= (q << 4) & 0xff;
                if (q & 0x80) q ^= 0x09;
                const x = q ^ (((q << 1) | (q >> 7)) & 0xff) ^ (((q << 2) | (q >> 6)) & 0xff) ^
                    (((q << 3) | (q >> 5)) & 0xff) ^ (((q << 4) | (q >> 4)) & 0xff);
                SBOX[p] = (x ^ 0x63) & 0xff;
            } while (p !== 1);
            SBOX[0] = 0x63;
            for (let i = 0; i < 256; i++) INV[SBOX[i]] = i;
        })();

        const xtime = (a) => ((a << 1) ^ ((a & 0x80) ? 0x1b : 0)) & 0xff;
        const mul = (a, b) => {
            let r = 0;
            for (let i = 0; i < 8; i++) { if (b & 1) r ^= a; b >>= 1; a = xtime(a); }
            return r;
        };

        function expandKey(keyBytes) {
            const nk = 4, nr = 10, w = [];
            for (let i = 0; i < nk; i++) w.push([keyBytes[4 * i], keyBytes[4 * i + 1], keyBytes[4 * i + 2], keyBytes[4 * i + 3]]);
            const rcon = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];
            for (let i = nk; i < 4 * (nr + 1); i++) {
                let t = w[i - 1].slice();
                if (i % nk === 0) {
                    t = [t[1], t[2], t[3], t[0]].map((b) => SBOX[b]);
                    t[0] ^= rcon[i / nk - 1];
                }
                w.push([0, 1, 2, 3].map((j) => w[i - nk][j] ^ t[j]));
            }
            return { w, nr };
        }

        function encBlock(block, w, nr) {
            let s = [0, 1, 2, 3].map((c) => [block[4 * c], block[4 * c + 1], block[4 * c + 2], block[4 * c + 3]]);
            const ark = (r) => { for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) s[c][k] ^= w[4 * r + c][k]; };
            ark(0);
            for (let r = 1; r <= nr; r++) {
                s = s.map((col) => col.map((b) => SBOX[b]));
                const n = [[], [], [], []];
                for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) n[c][k] = s[(c + k) % 4][k];
                s = n;
                if (r !== nr) {
                    s = s.map((a) => [
                        mul(a[0], 2) ^ mul(a[1], 3) ^ a[2] ^ a[3],
                        a[0] ^ mul(a[1], 2) ^ mul(a[2], 3) ^ a[3],
                        a[0] ^ a[1] ^ mul(a[2], 2) ^ mul(a[3], 3),
                        mul(a[0], 3) ^ a[1] ^ a[2] ^ mul(a[3], 2),
                    ]);
                }
                ark(r);
            }
            const out = [];
            for (let c = 0; c < 4; c++) out.push(...s[c]);
            return out;
        }

        function decBlock(block, w, nr) {
            let s = [0, 1, 2, 3].map((c) => [block[4 * c], block[4 * c + 1], block[4 * c + 2], block[4 * c + 3]]);
            const ark = (r) => { for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) s[c][k] ^= w[4 * r + c][k]; };
            ark(nr);
            for (let r = nr - 1; r >= 0; r--) {
                const n = [[], [], [], []];
                for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) n[(c + k) % 4][k] = s[c][k];
                s = n.map((col) => col.map((b) => INV[b]));
                ark(r);
                if (r !== 0) {
                    s = s.map((a) => [
                        mul(a[0], 14) ^ mul(a[1], 11) ^ mul(a[2], 13) ^ mul(a[3], 9),
                        mul(a[0], 9) ^ mul(a[1], 14) ^ mul(a[2], 11) ^ mul(a[3], 13),
                        mul(a[0], 13) ^ mul(a[1], 9) ^ mul(a[2], 14) ^ mul(a[3], 11),
                        mul(a[0], 11) ^ mul(a[1], 13) ^ mul(a[2], 9) ^ mul(a[3], 14),
                    ]);
                }
            }
            const out = [];
            for (let c = 0; c < 4; c++) out.push(...s[c]);
            return out;
        }

        const utf8 = (s) => Array.from(new TextEncoder().encode(s));
        const fromUtf8 = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));

        function cbcEncrypt(keyStr, ivStr, plain) {
            const key = utf8(keyStr.slice(0, 16));
            const iv = utf8(ivStr.slice(0, 16));
            const { w, nr } = expandKey(key);
            const data = utf8(plain);
            const pad = 16 - (data.length % 16);
            for (let i = 0; i < pad; i++) data.push(pad);
            const out = [];
            let prev = iv;
            for (let i = 0; i < data.length; i += 16) {
                const blk = data.slice(i, i + 16).map((b, k) => b ^ prev[k]);
                const enc = encBlock(blk, w, nr);
                out.push(...enc);
                prev = enc;
            }
            return out;
        }

        function cbcDecrypt(keyStr, ivStr, bytes) {
            const key = utf8(keyStr.slice(0, 16));
            const iv = utf8(ivStr.slice(0, 16));
            const { w, nr } = expandKey(key);
            const out = [];
            let prev = iv;
            for (let i = 0; i < bytes.length; i += 16) {
                const blk = bytes.slice(i, i + 16);
                const dec = decBlock(blk, w, nr);
                out.push(...dec.map((b, k) => b ^ prev[k]));
                prev = blk;
            }
            const pad = out[out.length - 1];
            if (pad >= 1 && pad <= 16) out.length -= pad;
            return out;
        }

        const b64encode = (bytes) => {
            let bin = '';
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            return btoa(bin);
        };
        const b64decode = (str) => {
            const bin = atob(str.replace(/\s+/g, ''));
            const out = [];
            for (let i = 0; i < bin.length; i++) out.push(bin.charCodeAt(i));
            return out;
        };

        return {
            encryptBak: (obj) => b64encode(cbcEncrypt(BAK_KEY, BAK_IV, JSON.stringify(obj))),
            decryptBak: (text) => JSON.parse(fromUtf8(cbcDecrypt(BAK_KEY, BAK_IV, b64decode(text)))),
        };
    })();

    /* ================================================================
     *  5. 静默缓存层
     *
     *  设计要点（重要）：
     *    - 后台只做「缓存」，绝不写题库、绝不改动已记录的答案集合
     *    - 每次扫描把「题目结构」和「当前选中态」分别存进两个 Map
     *    - 选中态可以反复刷新（缓存），但只有点「记录」时才把
     *      当前快照固化进 recorded，作为本次的答案
     *    - 这样即使你中途改选，也不会把半成品答案记进题库
     * ================================================================ */

    const cache = {
        examBase: null,       // doExam 抓到的题目结构（最可靠）
        answers: {},          // eid -> [选项ID]（接口回填的，通常为空）
        questions: new Map(), // fp -> { typeId, typeName, stem, options[], num, picked[] } 最后观察到的状态
        order: [],            // fp 的观察顺序
        recorded: null,       // 点「记录」后固化的快照 { at, items[], stats }
        lastScanAt: 0,
        scanCount: 0,
    };

    function rememberQuestion(q, fp) {
        const prev = cache.questions.get(fp);
        if (prev) {
            prev.picked = q.picked;      // 选中态刷新
            prev.lastSeen = Date.now();
            prev.seen = (prev.seen || 1) + 1;
            if (q.stem && !prev.stem) prev.stem = q.stem;
            if (q.options && q.options.length) prev.options = q.options;
            return prev;
        }
        const rec = { ...q, fp, lastSeen: Date.now(), seen: 1 };
        cache.questions.set(fp, rec);
        cache.order.push(fp);
        return rec;
    }

    // ---- doExam 载荷 ----
    function ingestExamPayload(payload) {
        try {
            const rt = payload && (payload.rt || payload);
            const base = rt && (rt.examBase || (rt.data && rt.data.examBase));
            if (!base || !Array.isArray(base.workExamParts)) return false;
            cache.examBase = base;
            let n = 0;
            const walk = (q) => {
                if (!q) return;
                const eid = q.eid;
                const direct = q.answer || q.stuAnswer || q.selected;
                if (eid && direct) {
                    const picked = Array.isArray(direct) ? direct.map(String)
                        : String(direct).split(',').map((x) => x.trim()).filter(Boolean);
                    if (picked.length) cache.answers[eid] = picked;
                }
                n += 1;
                (q.questionChildrens || []).forEach(walk);
            };
            base.workExamParts.forEach((p) => (p.questionDtos || []).forEach(walk));
            log(`已缓存试卷结构：${n} 道题（含子题）`, 'success');
            renderStatus();
            return true;
        } catch (e) {
            log(`试卷结构解析失败：${e.message}`, 'error');
            return false;
        }
    }

    /* ================================================================
     *  ⚠️ v3.0.0 移除了网络拦截（原 hookNetwork）
     *
     *  原因：v2.0.0 会替换 window.fetch 与 XMLHttpRequest.prototype.send，
     *  这两个函数的 toString() 就不再包含 "[native code]"。
     *  智慧树页面自带 isAllNative() 校验（实测反复在控制台报
     *  "Cannot read properties of undefined (reading 'call')"），
     *  一旦发现关键 API 非原生就会判定为异常并把你踢出考试页。
     *
     *  爱问答助手不碰网络层，所以从未被踢出。v3 与它保持同级别：
     *  只读 DOM，不改任何浏览器内置对象。
     * ================================================================ */

    /* ================================================================
     *  6. DOM 静默扫描（只缓存，不记录）
     *
     *  保守策略：
     *    - 每个周期只读「当前可见」的那一道题（试卷是单题渲染）
     *    - 先比题干指纹，没变化就直接返回，不去碰选项节点
     *    - 全程只读 DOM 属性，不做任何写操作、不挂钩子
     * ================================================================ */

    let lastFingerprint = '';
    let lastSig = '';
    let lastScanAt0 = 0;
    const scanPerf = { ticks: 0, reads: 0, hits: 0, skips: 0 };

    // 廉价签名：只读选中项的 input.value，拼成字符串。
    // 比 readOneStem 轻得多（不读 innerText、不构造对象），
    // 用于判断"同一题上是否改选过了"。
    // 注意：格式必须与 silentScan 里写 lastSig 时完全一致（join(',')），
    // 否则每轮都会被判为"有变化"，跳过逻辑失效。
    function quickSig(stemEl) {
        const box = stemEl.parentElement;
        if (!box) return '';
        const vals = [];
        const nodes = box.querySelectorAll('.nodeLab');
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i];
            if (!n.querySelector('.onChecked')) continue;
            const inp = n.querySelector('input');
            if (inp) vals.push(inp.value || '');
        }
        return vals.join(',');
    }

    function readAllVisibleStems() {
        const stems = document.querySelectorAll('.subject_stem');
        if (!stems.length) return [];
        // 单题渲染：可见的通常只有一个。用个循环直接返回，避免构造中间数组
        const out = [];
        for (let i = 0; i < stems.length; i++) {
            const s = stems[i];
            if (s.offsetParent !== null) out.push(s);
        }
        return out.length ? out : [stems[0]];
    }

    function readOneStem(stemEl) {
        const box = stemEl.parentElement;
        if (!box) return null;

        const numEl = stemEl.querySelector('.subject_num span');
        const num = numEl ? parseInt(String(numEl.innerText).replace(/\D/g, ''), 10) : 0;
        const typeEl = stemEl.querySelector('.subject_type span');
        const typeName = typeEl ? String(typeEl.innerText).replace(/[【】]/g, '').trim() : '';
        const stemNode = stemEl.querySelector('.subject_describe');
        const stem = normalizeQuestion(stemNode ? stemNode.innerText : '');

        const options = [];
        box.querySelectorAll('.nodeLab').forEach((node) => {
            const input = node.querySelector('input');
            if (!input) return;
            const label = node.querySelector('.ABCase') || node.querySelector('.label span');
            const detail = node.querySelector('.node_detail');
            const text = normalizeQuestion(detail ? detail.innerText : '');
            if (!text) return;
            // 单选用 .ABCase.onChecked，多选/判断用 span.onChecked —— 统一取 .onChecked
            const checked = !!node.querySelector('.onChecked');
            options.push({ id: String(input.value || ''), label: label ? String(label.innerText).trim() : '', text, checked });
        });

        if (!stem || !options.length) return null;
        return { num, typeName, stem, options };
    }

    // 静默扫描：把当前看到的题目与选中态写进缓存（不写 recorded）
    //
    // 性能设计：先只读题干文本做指纹比对。题干没变 → 直接返回，
    // 完全不去碰 .nodeLab / input 这些子节点。翻题时才真正读选项。
    // 这样 0.3 秒一轮在「停在同一题」时几乎没有 DOM 开销。
    function silentScan(force) {
        scanPerf.ticks += 1;
        lastScanAt0 = Date.now();

        const stems = readAllVisibleStems();
        if (!stems.length) return 0;

        let touched = 0;
        for (let i = 0; i < stems.length; i++) {
            const stemEl = stems[i];
            // 轻量读：只取题干文本，不碰选项
            const stemNode = stemEl.querySelector('.subject_describe');
            const rawStem = normalizeQuestion(stemNode ? stemNode.innerText : '');
            if (!rawStem) { scanPerf.skips += 1; continue; }
            const fp = fingerprint(rawStem);
            if (!fp) { scanPerf.skips += 1; continue; }

            // 关键：只看题干不够。同一题上改选时题干不变，
            // 所以要先确认"选中态"有没有变化，才决定能否跳过。
            // 这里用一个极廉价的检查：数 .onChecked 的个数 + 其 input.value 拼接。
            // 只在题干未变时做，成本仅为 readOneStem 的一小部分。
            if (!force && fp === lastFingerprint) {
                const quick = quickSig(stemEl);
                if (quick === lastSig) { scanPerf.skips += 1; continue; }
                lastSig = quick;
            }

            // 题干或选中态变了 → 完整读取这道题
            const q = readOneStem(stemEl);
            if (!q) continue;
            scanPerf.reads += 1;
            scanPerf.hits += 1;

            const picked = q.options.filter((o) => o.checked).map((o) => o.text);
            rememberQuestion({
                num: q.num, typeName: q.typeName, stem: q.stem,
                options: q.options.map((o) => o.text), picked,
            }, fp);
            lastFingerprint = fp;
            lastSig = q.options.filter((o) => o.checked).map((o) => o.id).join(',');
            touched += 1;
        }

        if (touched) {
            cache.lastScanAt = Date.now();
            cache.scanCount += 1;
        }
        return touched;
    }

    /* ================================================================
     *  7. 「记录」——把当前缓存固化成一次快照
     * ================================================================ */

    function examQuestionsFlat() {
        const list = [];
        if (!cache.examBase) return list;
        const walk = (q, parentStem) => {
            if (!q) return;
            const stem = normalizeQuestion(q.name);
            const children = q.questionChildrens || [];
            if (children.length) {
                children.forEach((c) => walk(c, stem));
                return;
            }
            const typeId = (q.questionType && q.questionType.id) || 0;
            const opts = (q.questionOptions || []).map((o) => ({ id: String(o.id), text: normalizeQuestion(o.content) }));
            const pickedIds = cache.answers[q.eid] || [];
            list.push({
                fp: fingerprint(parentStem ? `${parentStem}\n${stem}` : stem),
                stem: parentStem ? `${parentStem}\n${stem}` : stem,
                typeId, typeName: (q.questionType && q.questionType.name) || '',
                options: opts.map((o) => o.text),
                ids: opts.map((o) => o.id),
                pickedIds,
            });
        };
        (cache.examBase.workExamParts || []).forEach((p) => (p.questionDtos || []).forEach((q) => walk(q, '')));
        return list;
    }

    function doRecord() {
        // 强制全量重读一次：跳过题干指纹优化，确保当前这题的最新选中态进缓存
        // （因为你在同一题上改选时，题干指纹没变，普通扫描会跳过）
        silentScan(true);

        const items = [];
        const seen = new Set();
        const push = (o) => {
            if (seen.has(o.fp)) return;
            seen.add(o.fp);
            items.push(o);
        };

        // 1) DOM 缓存（含题干与选中态）
        cache.order.forEach((fp) => {
            const q = cache.questions.get(fp);
            if (!q) return;
            push({
                fp, stem: q.stem, typeName: q.typeName, options: q.options,
                answer: q.picked.slice(), num: q.num, src: 'dom',
            });
        });

        // 2) 接口结构里 DOM 没覆盖到的题（若接口回填了答案则可补）
        examQuestionsFlat().forEach((q) => {
            if (seen.has(q.fp)) return;
            const answer = q.options.filter((_, i) => q.pickedIds.indexOf(q.ids[i]) >= 0);
            if (!answer.length) return; // 没答案的接口题先不记
            push({ fp: q.fp, stem: q.stem, typeName: q.typeName, options: q.options, answer, num: 0, src: 'api' });
        });

        const answered = items.filter((i) => i.answer.length);
        const unfinished = items.filter((i) => !i.answer.length);

        cache.recorded = {
            at: Date.now(),
            items: answered,
            unfinished: unfinished.map((u) => ({ stem: u.stem, num: u.num })),
            stats: {
                total: items.length,
                answered: answered.length,
                unfinished: unfinished.length,
                fromDom: answered.filter((i) => i.src === 'dom').length,
                fromApi: answered.filter((i) => i.src === 'api').length,
            },
        };

        log(`已记录 ${answered.length} 题（来自页面 ${cache.recorded.stats.fromDom}、接口 ${cache.recorded.stats.fromApi}）` +
            (unfinished.length ? `，另有 ${unfinished.length} 题未选` : ''), 'success');
        renderStatus();
        renderNewList();
        return cache.recorded.stats;
    }

    /* ================================================================
     *  8. 题库载入与合并
     * ================================================================ */

    let oldBank = [];
    let oldIndex = new Map();

    function indexBank(items) {
        const m = new Map();
        items.forEach((it) => { if (it && it.question) m.set(fingerprint(it.question), it); });
        return m;
    }

    function readFile(file) {
        return new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result || ''));
            fr.onerror = () => reject(new Error('读取文件失败'));
            fr.readAsText(file, 'utf-8');
        });
    }

    async function loadBank(file) {
        try {
            const text = await readFile(file);
            const arr = AES.decryptBak(text);
            if (!Array.isArray(arr)) throw new Error('内容不是数组');
            oldBank = arr;
            oldIndex = indexBank(arr);
            withAnswer = arr.filter((i) => i.answer && i.answer.length).length;
            log(`已载入题库：${arr.length} 题（其中 ${withAnswer} 题有答案）`, 'success');
            renderStatus();
            renderNewList();
        } catch (e) {
            toast(`题库解析失败：${e.message}`, 'error');
        }
    }
    let withAnswer = 0;

    function typeCodeOf(rec) {
        const n = rec.typeName || '';
        if (n.indexOf('多选') >= 0) return '1';
        if (n.indexOf('判断') >= 0) return '3';
        if (n.indexOf('填空') >= 0) return '2';
        if (n.indexOf('简答') >= 0 || n.indexOf('阅读') >= 0) return '15';
        return '0';
    }

    function hash32(s) {
        let h = 0;
        for (let i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; }
        let out = '';
        for (let i = 0; i < 8; i++) { out += ((h >>> (i * 4)) & 0xf).toString(16); h = (h * 31 + 7) | 0; }
        return (out + out + out + out).slice(0, 32);
    }

    // 计算「本次合并会新增 / 冲突 / 相同」的清单（不发请求、不落盘）
    function previewMerge() {
        const rec = cache.recorded;
        if (!rec) return { added: [], updated: [], same: [], unknown: [] };
        const added = [], updated = [], same = [];
        rec.items.forEach((it) => {
            const old = oldIndex.get(it.fp);
            if (!old) { added.push(it); return; }
            const oldAns = (old.answer || []).map(normalizeQuestion).join('\u0001');
            const newAns = it.answer.map(normalizeQuestion).join('\u0001');
            if (oldAns === newAns) same.push(it);
            else updated.push({ ...it, oldAnswer: old.answer });
        });
        return { added, updated, same };
    }

    function buildMerged() {
        const merged = oldBank.slice();
        const index = new Map(oldIndex);
        const rec = cache.recorded;
        if (rec) {
            rec.items.forEach((it) => {
                const type = typeCodeOf(it);
                const base = {
                    type,
                    question: normalizeQuestion(it.stem),
                    options: it.options.map(normalizeQuestion),
                    answer: it.answer.map(normalizeQuestion),
                    createTime: Math.floor(Date.now() / 1000),
                };
                base.key = 'ques1_' + hash32(base.question + '|' + base.options.join('|'));
                const old = index.get(it.fp);
                if (!old) {
                    index.set(it.fp, base);
                    merged.push(base);
                } else if (settings.mergeOverwrite) {
                    old.answer = base.answer;
                    if (base.options.length) old.options = base.options;
                    old.type = base.type || old.type;
                }
            });
        }
        return merged;
    }

    /* ================================================================
     *  9. 导出
     * ================================================================ */

    function download(name, text, mime = 'application/text') {
        const blob = new Blob([text], { type: mime });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    }

    function stampName() {
        const d = new Date();
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }

    function doExport() {
        if (!cache.recorded) {
            toast('还没有记录，请先点「记录选项」', 'warn');
            return;
        }
        if (!cache.recorded.items.length) {
            toast('这次没有可导出的答案', 'warn');
            return;
        }
        const merged = buildMerged();
        const done = merged.filter((i) => i.answer && i.answer.length).length;
        download(`题库合并-${stampName()}.bak`, AES.encryptBak(merged));
        log(`已导出：${merged.length} 题，其中 ${done} 题有答案`, 'success');
        toast(`已导出 ${merged.length} 题（${done} 题有答案）`, 'success');
    }

    function doExportTxt() {
        if (!cache.recorded || !cache.recorded.items.length) {
            toast('还没有记录，请先点「记录选项」', 'warn');
            return;
        }
        const lines = [];
        cache.recorded.items.forEach((it, i) => {
            lines.push(`${i + 1}. ${stripHtml(it.stem)}`);
            it.options.forEach((o, k) => {
                const mark = it.answer.indexOf(o) >= 0 ? ' ✔' : '';
                lines.push(`   ${String.fromCharCode(65 + k)}. ${stripHtml(o)}${mark}`);
            });
            lines.push(`   答案：${it.answer.map(stripHtml).join(' / ')}`);
            lines.push('');
        });
        download(`本次记录-${stampName()}.txt`, lines.join('\n'), 'text/plain');
    }

    /* ================================================================
     *  10. UI
     * ================================================================ */

    function injectStyles() {
        if (document.getElementById(id('style'))) return;
        const style = document.createElement('style');
        style.id = id('style');
        style.textContent = `
            .${el('panel')}, .${el('log-panel')}, .${el('toast-stack')}, .${el('list-panel')} {
                --p: #2563eb; --onp: #fff; --surf: #fff; --onsurf: #1a1c1e;
                --surfvar: #f3f4f6; --onsurfvar: #4b5563; --outline: #9ca3af; --outlinevar: #e5e7eb;
                --err: #dc2626; --ok: #16a34a; --warn: #d97706; --add: #f0fdf4; --conf: #fffbeb;
                --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
            }
            .${el('panel')}, .${el('list-panel')} {
                position: fixed; right: 24px; width: 340px; background: var(--surf);
                border-radius: 16px; box-shadow: 0 2px 6px 2px rgba(17,24,39,.15), 0 1px 2px rgba(17,24,39,.3);
                color: var(--onsurf); font-family: var(--font); font-size: 13px;
                z-index: 2147483000; overflow: hidden; user-select: none;
            }
            .${el('panel')} { top: 90px; }
            .${el('list-panel')} { top: 90px; right: 380px; width: 380px; max-height: 70vh; display: none; flex-direction: column; }
            .${el('list-panel')}.show { display: flex; }
            .${el('header')} {
                display: flex; align-items: center; gap: 8px; padding: 12px 16px;
                cursor: move; border-bottom: 1px solid var(--outlinevar);
            }
            .${el('title')} { font-weight: 500; font-size: 14px; flex: 1; }
            .${el('ver')} { font-size: 10px; color: var(--onsurfvar); background: var(--surfvar); padding: 2px 7px; border-radius: 999px; }
            .${el('icon-btn')} {
                background: transparent; border: none; color: var(--onsurfvar); width: 30px; height: 30px;
                border-radius: 50%; cursor: pointer; font-size: 13px; font-family: inherit;
            }
            .${el('icon-btn')}:hover { background: rgba(0,0,0,.06); }
            .${el('body')} { padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 10px; }
            .${el('panel')}.collapsed .${el('body')} { display: none; }
            .${el('row')} { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--onsurfvar); }
            .${el('dot')} { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); flex-shrink: 0; }
            .${el('dot')}.idle { background: var(--warn); }
            .${el('stats')} {
                font-size: 12px; line-height: 1.75; color: var(--onsurfvar);
                background: var(--surfvar); border-radius: 10px; padding: 9px 11px;
            }
            .${el('stats')} b { color: var(--onsurf); font-weight: 600; }
            .${el('stats')} .add { color: var(--ok); font-weight: 600; }
            .${el('stats')} .conf { color: var(--warn); font-weight: 600; }
            .${el('btn')} {
                border: none; border-radius: 999px; padding: 9px 16px; font-size: 12.5px;
                cursor: pointer; font-family: inherit; font-weight: 500; transition: all .15s;
                color: var(--onsurfvar); background: transparent;
            }
            .${el('btn')}.primary { background: var(--p); color: var(--onp); }
            .${el('btn')}.primary:hover { filter: brightness(1.08); }
            .${el('btn')}.ghost { border: 1px solid var(--outlinevar); }
            .${el('btn')}.ghost:hover { background: rgba(0,0,0,.04); }
            .${el('btn')}:disabled { opacity: .45; cursor: not-allowed; }
            .${el('actions')} { display: flex; gap: 8px; flex-wrap: wrap; }
            .${el('actions')} .${el('btn')} { flex: 1; min-width: 0; }
            .${el('list-body')} { overflow-y: auto; padding: 10px 14px 14px; display: flex; flex-direction: column; gap: 8px; }
            .${el('item')} {
                border: 1px solid var(--outlinevar); border-radius: 10px; padding: 9px 11px;
                font-size: 12px; line-height: 1.6; color: var(--onsurf);
            }
            .${el('item')}.is-add { background: var(--add); border-color: #bbf7d0; }
            .${el('item')}.is-conf { background: var(--conf); border-color: #fde68a; }
            .${el('item')}.is-same { opacity: .55; }
            .${el('item')} .tag {
                display: inline-block; font-size: 10px; padding: 1px 6px; border-radius: 999px;
                background: var(--surfvar); color: var(--onsurfvar); margin-right: 6px;
            }
            .${el('item')} .stem { font-weight: 500; margin: 4px 0; word-break: break-all; }
            .${el('item')} .opt { color: var(--onsurfvar); font-size: 11.5px; }
            .${el('item')} .opt.on { color: var(--ok); font-weight: 600; }
            .${el('item')} .old { color: var(--warn); font-size: 11.5px; }
            .${el('log-panel')} {
                position: fixed; left: 16px; bottom: 16px; width: 330px; background: var(--surf);
                border-radius: 16px; box-shadow: 0 2px 6px 2px rgba(17,24,39,.15);
                color: var(--onsurf); font-family: var(--font); font-size: 12.5px;
                z-index: 2147482999; overflow: hidden;
            }
            .${el('log-header')} {
                display: flex; align-items: center; gap: 6px; padding: 10px 14px;
                font-weight: 500; font-size: 13px; border-bottom: 1px solid var(--outlinevar); cursor: pointer;
            }
            .${el('log-header')} .spacer { flex: 1; }
            .${el('log-list')} { max-height: 170px; overflow-y: auto; padding: 8px 14px 10px; }
            .${el('log-panel')}.collapsed .${el('log-list')} { display: none; }
            .${el('log-item')} { font-size: 11.5px; line-height: 1.6; color: var(--onsurfvar); word-break: break-all; }
            .${el('log-item')}::before { content: attr(data-t) '  '; color: var(--outline); font-size: 10.5px; }
            .${el('log-success')} { color: var(--ok); }
            .${el('log-error')} { color: var(--err); }
            .${el('log-warn')} { color: var(--warn); }
            .${el('toast-stack')} {
                position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%);
                z-index: 2147483647; display: flex; flex-direction: column-reverse; gap: 8px; pointer-events: none;
            }
            .${el('toast')} {
                background: #fff; border-left: 3px solid var(--p); color: var(--onsurf);
                padding: 12px 18px; border-radius: 12px; font-size: 13px; font-family: var(--font);
                box-shadow: 0 2px 6px 2px rgba(17,24,39,.15); max-width: 70vw;
                opacity: 0; transform: translateY(8px); transition: opacity .25s, transform .25s;
            }
            .${el('toast')}.show { opacity: 1; transform: translateY(0); }
            .${el('toast-error')} { border-left-color: var(--err); }
            .${el('toast-success')} { border-left-color: var(--ok); }
            .${el('toast-warn')} { border-left-color: var(--warn); }
        `;
        document.head.appendChild(style);
    }

    function createPanel() {
        const panel = document.createElement('div');
        panel.id = id('panel');
        panel.className = el('panel') + (GM.getValue('panelCollapsed', false) ? ' collapsed' : '');
        panel.innerHTML = `
            <div class="${el('header')}">
                <span>${APP_ICON}</span>
                <span class="${el('title')}">${escapeHtml(APP_NAME)}<span class="${el('ver')}">v${SCRIPT_VERSION}</span></span>
                <button class="${el('icon-btn')}" id="${id('collapseBtn')}" title="折叠">—</button>
            </div>
            <div class="${el('body')}">
                <div class="${el('row')}">
                    <span class="${el('dot')} idle" id="${id('dot')}"></span>
                    <span id="${id('statusText')}">正在静默缓存题目…</span>
                </div>
                <div class="${el('stats')}" id="${id('stats')}">题库 0 题｜已缓存 0 题</div>
                <div class="${el('actions')}">
                    <button class="${el('btn')} ghost" id="${id('loadBtn')}">载入 .bak</button>
                    <button class="${el('btn')} ghost" id="${id('logBtn')}">日志</button>
                </div>
                <div class="${el('actions')}">
                    <button class="${el('btn')} primary" id="${id('recBtn')}">记录选项</button>
                </div>
                <div class="${el('actions')}">
                    <button class="${el('btn')} primary" id="${id('expBtn')}" disabled>导出 .bak</button>
                    <button class="${el('btn')} ghost" id="${id('expTxtBtn')}" disabled>导出清单</button>
                </div>
                <div class="${el('row')}" style="justify-content:space-between">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                        <input type="checkbox" id="${id('autoScan')}"> 后台缓存
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                        <input type="checkbox" id="${id('overwrite')}"> 覆盖旧答案
                    </label>
                </div>
                <input type="file" accept=".bak" id="${id('fileInput')}" style="display:none">
            </div>
        `;
        return panel;
    }

    function createListPanel() {
        const p = document.createElement('div');
        p.id = id('listPanel');
        p.className = el('list-panel');
        p.innerHTML = `
            <div class="${el('header')}">
                <span>📋</span>
                <span class="${el('title')}">本次记录明细</span>
                <button class="${el('icon-btn')}" id="${id('listCloseBtn')}">✕</button>
            </div>
            <div class="${el('list-body')}" id="${id('listBody')}"></div>
        `;
        return p;
    }

    function renderStatus() {
        const dot = document.getElementById(id('dot'));
        const txt = document.getElementById(id('statusText'));
        const stats = document.getElementById(id('stats'));
        const rec = cache.recorded;
        if (dot) dot.className = el('dot') + (cache.questions.size ? '' : ' idle');
        if (txt) {
            if (rec) {
                const t = new Date(rec.at);
                const p = (n) => String(n).padStart(2, '0');
                txt.textContent = `已于 ${p(t.getHours())}:${p(t.getMinutes())} 记录 ${rec.stats.answered} 题`;
            } else {
                txt.textContent = cache.questions.size
                    ? `后台缓存中（${cache.questions.size} 题），答完点「记录选项」`
                    : '等待题目出现…（切换题目即可）';
            }
        }
        if (stats) {
            const prev = rec ? previewMerge() : { added: [], updated: [], same: [] };
            let html = `题库 <b>${oldBank.length}</b> 题`;
            if (oldBank.length) html += `（<b>${withAnswer}</b> 题有答案）`;
            html += `｜已缓存 <b>${cache.questions.size}</b> 题`;
            if (rec) {
                html += `<br>本次记录 <b>${rec.stats.answered}</b> 题`
                    + (rec.stats.unfinished ? `，<span class="conf">${rec.stats.unfinished} 题未选</span>` : '');
                if (oldBank.length) {
                    html += `<br>新增 <span class="add">${prev.added.length}</span>`
                        + `｜冲突 <span class="conf">${prev.updated.length}</span>`
                        + `｜已存在 ${prev.same.length}`;
                }
            }
            stats.innerHTML = html;
        }
        const exp = document.getElementById(id('expBtn'));
        const expTxt = document.getElementById(id('expTxtBtn'));
        const has = rec && rec.stats.answered > 0;
        if (exp) exp.disabled = !has;
        if (expTxt) expTxt.disabled = !has;
    }

    function renderNewList() {
        const panel = document.getElementById(id('listPanel'));
        const body = document.getElementById(id('listBody'));
        if (!panel || !body) return;
        const rec = cache.recorded;
        if (!rec) { body.innerHTML = '<div style="font-size:12px;color:#6b7280">还没有记录</div>'; return; }
        const prev = previewMerge();
        const blocks = [];

        const renderItem = (it, kind) => {
            const tag = kind === 'add' ? '<span class="tag" style="background:#dcfce7;color:#166534">新增</span>'
                : kind === 'conf' ? '<span class="tag" style="background:#fef3c7;color:#92400e">冲突</span>'
                    : '<span class="tag">已存在</span>';
            const opts = (it.options || []).map((o, k) => {
                const on = (it.answer || []).indexOf(o) >= 0;
                return `<div class="opt${on ? ' on' : ''}">${String.fromCharCode(65 + k)}. ${escapeHtml(stripHtml(o))}${on ? ' ✔' : ''}</div>`;
            }).join('');
            const oldLine = kind === 'conf'
                ? `<div class="old">旧答案：${escapeHtml((it.oldAnswer || []).map(stripHtml).join(' / '))}</div>` : '';
            return `<div class="${el('item')} ${el(`is-${kind}`)}">
                ${tag}<span style="font-size:11px;color:#6b7280">${escapeHtml(it.typeName || '')}</span>
                <div class="stem">${escapeHtml(stripHtml(it.stem)).slice(0, 300)}</div>
                ${opts}${oldLine}
            </div>`;
        };

        if (prev.added.length) {
            blocks.push(`<div style="font-size:12px;font-weight:600;color:#166534">新增 ${prev.added.length} 题</div>`);
            prev.added.forEach((it) => blocks.push(renderItem(it, 'add')));
        }
        if (prev.updated.length) {
            blocks.push(`<div style="font-size:12px;font-weight:600;color:#92400e;margin-top:6px">与题库冲突 ${prev.updated.length} 题</div>`);
            prev.updated.forEach((it) => blocks.push(renderItem(it, 'conf')));
        }
        if (prev.same.length) {
            blocks.push(`<div style="font-size:12px;font-weight:600;color:#6b7280;margin-top:6px">题库已有且答案相同 ${prev.same.length} 题</div>`);
            prev.same.slice(0, 30).forEach((it) => blocks.push(renderItem(it, 'same')));
        }
        if (rec.stats.unfinished) {
            blocks.push(`<div style="font-size:12px;font-weight:600;color:#92400e;margin-top:6px">未选 ${rec.stats.unfinished} 题</div>`);
            rec.unfinished.slice(0, 20).forEach((u) => blocks.push(
                `<div class="${el('item')}">${escapeHtml(stripHtml(u.stem)).slice(0, 160)}</div>`));
        }
        body.innerHTML = blocks.join('') || '<div style="font-size:12px;color:#6b7280">没有内容</div>';
    }

    let lastPreview = null;

    function setupPanelEvents(panel) {
        const collapseBtn = panel.querySelector(`#${id('collapseBtn')}`);
        collapseBtn.addEventListener('click', () => {
            const c = panel.classList.toggle('collapsed');
            GM.setValue('panelCollapsed', c);
            collapseBtn.textContent = c ? '▢' : '—';
        });
        if (GM.getValue('panelCollapsed', false)) collapseBtn.textContent = '▢';

        const header = panel.querySelector(`.${el('header')}`);
        let drag = false, sx = 0, sy = 0, sl = 0, st = 0;
        header.addEventListener('mousedown', (e) => {
            if (e.target.closest('button')) return;
            drag = true; sx = e.clientX; sy = e.clientY;
            const r = panel.getBoundingClientRect(); sl = r.left; st = r.top;
            panel.style.right = 'auto'; e.preventDefault();
        });
        document.addEventListener('mousemove', (e) => {
            if (!drag) return;
            panel.style.left = Math.max(0, Math.min(window.innerWidth - panel.offsetWidth, sl + e.clientX - sx)) + 'px';
            panel.style.top = Math.max(0, Math.min(window.innerHeight - 44, st + e.clientY - sy)) + 'px';
        });
        document.addEventListener('mouseup', () => {
            if (!drag) return;
            drag = false;
            GM.setValue('panelPos', { left: panel.style.left, top: panel.style.top });
        });
        const pos = GM.getValue('panelPos', null);
        if (pos && pos.left && pos.top) { panel.style.right = 'auto'; panel.style.left = pos.left; panel.style.top = pos.top; }

        const autoEl = panel.querySelector(`#${id('autoScan')}`);
        const overEl = panel.querySelector(`#${id('overwrite')}`);
        autoEl.checked = !!settings.autoScan;
        overEl.checked = !!settings.mergeOverwrite;
        autoEl.addEventListener('change', () => { settings.autoScan = autoEl.checked; saveSettings(settings); syncLoop(); });
        overEl.addEventListener('change', () => {
            settings.mergeOverwrite = overEl.checked; saveSettings(settings);
            renderStatus(); renderNewList();
        });

        panel.querySelector(`#${id('loadBtn')}`).addEventListener('click', () => panel.querySelector(`#${id('fileInput')}`).click());
        panel.querySelector(`#${id('fileInput')}`).addEventListener('change', (e) => {
            const f = e.target.files && e.target.files[0];
            if (f) loadBank(f);
            e.target.value = '';
        });

        panel.querySelector(`#${id('recBtn')}`).addEventListener('click', () => {
            const s = doRecord();
            toast(`已记录 ${s.answered} 题` + (s.unfinished ? `，${s.unfinished} 题未选` : ''), 'success');
            const lp = ensureListPanel();
            lp.classList.add('show');
        });

        panel.querySelector(`#${id('expBtn')}`).addEventListener('click', doExport);
        panel.querySelector(`#${id('expTxtBtn')}`).addEventListener('click', doExportTxt);
        panel.querySelector(`#${id('logBtn')}`).addEventListener('click', () => ensureLogPanel());
    }

    function ensurePanel() {
        if (!document.body) return null;
        let panel = document.getElementById(id('panel'));
        if (!panel) {
            injectStyles();
            panel = createPanel();
            document.body.appendChild(panel);
            setupPanelEvents(panel);
        }
        renderStatus();
        return panel;
    }

    function ensureListPanel() {
        injectStyles();
        let p = document.getElementById(id('listPanel'));
        if (!p) {
            p = createListPanel();
            document.body.appendChild(p);
            p.querySelector(`#${id('listCloseBtn')}`).addEventListener('click', () => p.classList.remove('show'));
        }
        renderNewList();
        return p;
    }

    function ensureLogPanel() {
        if (!document.body) return;
        injectStyles();
        let panel = document.getElementById(id('logPanel'));
        if (!panel) {
            panel = document.createElement('div');
            panel.id = id('logPanel');
            panel.className = el('log-panel');
            panel.innerHTML = `
                <div class="${el('log-header')}" id="${id('logHeader')}">
                    <span>📋 采集日志</span><span class="spacer"></span>
                    <button class="${el('icon-btn')}" id="${id('logClearBtn')}">🗑</button>
                </div>
                <div class="${el('log-list')}" id="${id('logList')}"></div>`;
            document.body.appendChild(panel);
            panel.querySelector(`#${id('logHeader')}`).addEventListener('click', (e) => {
                if (e.target.closest('button')) return;
                panel.classList.toggle('collapsed');
            });
            panel.querySelector(`#${id('logClearBtn')}`).addEventListener('click', () => {
                logEntries.length = 0; renderLog();
            });
        } else {
            panel.classList.remove('collapsed');
        }
        renderLog();
    }

    /* ================================================================
     *  11. 后台静默扫描循环
     * ================================================================ */

    let loopTimer = null;

    function syncLoop() {
        if (loopTimer) { clearInterval(loopTimer); loopTimer = null; }
        if (!settings.autoScan) return;
        // 0.3 秒一轮：题干没变时只做一次文本比对，开销极低。
        // 用 setInterval 而非 MutationObserver —— 后者会留下可检测的观察者痕迹。
        const intervalMs = Math.max(300, Math.round(settings.scanIntervalSec * 1000));
        loopTimer = setInterval(() => {
            if (!settings.autoScan) { clearInterval(loopTimer); loopTimer = null; return; }
            if (document.hidden) return;
            const n = silentScan();
            if (n) renderStatus();
        }, intervalMs);
    }

    /* ================================================================
     *  12. 启动
     * ================================================================ */

    function boot() {
        injectStyles();
        ensurePanel();
        // v3.0.0：不再调用 hookNetwork()，不对 fetch/XHR 做任何改动
        silentScan(true);
        syncLoop();

        // 自检：确认浏览器内置 API 仍是原生实现（供排查用）
        try {
            const xhrNative = /native code/.test(XMLHttpRequest.prototype.send.toString());
            const fetchNative = /native code/.test(window.fetch.toString());
            log(`自检：XHR.send 原生=${xhrNative}，fetch 原生=${fetchNative}`, xhrNative && fetchNative ? 'success' : 'warn');
        } catch (e) { /* ignore */ }

        GM.registerMenuCommand('显示/隐藏面板', () => {
            const p = document.getElementById(id('panel'));
            if (!p) { ensurePanel(); return; }
            p.style.display = p.style.display === 'none' ? '' : 'none';
        });
        GM.registerMenuCommand('记录当前选项', () => {
            const s = doRecord();
            toast(`已记录 ${s.answered} 题`, 'success');
        });
        GM.registerMenuCommand('查看本次记录', () => ensureListPanel().classList.add('show'));
        GM.registerMenuCommand('导出 .bak', doExport);

        log(`${APP_NAME} v${SCRIPT_VERSION} 已加载（后台静默缓存，点「记录」才保存）`);
        GM.pageWindow.__ZHEAM__ = {
            version: SCRIPT_VERSION,
            get cache() { return cache; },
            get oldBank() { return oldBank; },
            get recorded() { return cache.recorded; },
            scan: silentScan,
            record: doRecord,
            preview: previewMerge,
            exportBak: doExport,
            bak: { encrypt: (a) => AES.encryptBak(a), decrypt: (t) => AES.decryptBak(t) },
            util: { normalizeQuestion, fingerprint },
            logs: () => logEntries.slice(),
        };
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();
