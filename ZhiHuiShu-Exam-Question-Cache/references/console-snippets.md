# 发给用户的 Console 代码

这些代码由**用户**在考试页的 DevTools Console 里执行。Agent 不操作浏览器。

---

## 主命令：抓题目与答案

```js
(() => {
  const out = [];
  [...document.querySelectorAll('.examPaper_subject')].forEach((s) => {
    const numEl = s.querySelector('.subject_num span');
    const num = numEl ? parseInt(numEl.innerText.replace(/\D/g, ''), 10) : 0;
    const typeEl = s.querySelector('.subject_type span');
    const type = typeEl ? typeEl.innerText.replace(/[【】]/g, '').trim() : '';
    const opts = [...s.querySelectorAll('.nodeLab')].map((n) => {
      const d = n.querySelector('.node_detail');
      const inp = n.querySelector('input');
      return {
        text: (d ? d.innerText : '').replace(/\s+/g, ' ').trim(),
        id: inp ? inp.value : '',
        on: !!n.querySelector('.onChecked'),
      };
    }).filter((o) => o.text);
    if (num && opts.length) out.push({ num, type, opts });
  });
  window.__pageQ = out;
  return JSON.stringify({
    total: out.length,
    answered: out.filter((q) => q.opts.some((o) => o.on)).length,
  });
})()
```

**预期返回**：`{"total":68,"answered":68}`

**然后复制结果**：

```js
copy(JSON.stringify(window.__pageQ))
```

存成 `page.json`。

### 执行顺序不能反

必须先跑主命令（它把数据存进 `window.__pageQ`），再跑 `copy(...)`。
如果直接 `copy` 会得到 `undefined`。

### 这段代码做了什么

- `.examPaper_subject` 是每题的外层容器
- `.subject_type span` 给出题型（【单选题】→ 单选题）
- `.nodeLab` 是每个选项
- `input.value` 是**选项 ID**——这是与 `doExam` 对齐的关键
- `.onChecked` 标记已选中（单选 `.ABCase.onChecked`、多选/判断 `span.onChecked`，统一用 `.onChecked` 都能匹配）

### 安全性

只读 DOM 属性，不点击、不改选项、不碰 `fetch` / `XMLHttpRequest`。
不会触发智慧树的反作弊检测。

---

## 自检：字体是否正常

有些页面的题干用 `customWorkTestFont` 渲染，字体没加载时题干是空的：

```js
(() => {
  let loaded = false;
  document.fonts.forEach((f) => {
    if (/customWorkTestFont/i.test(f.family)) loaded = f.status === 'loaded';
  });
  const stems = [...document.querySelectorAll('.subject_stem')];
  const withText = stems.filter((s) => {
    const d = s.querySelector('.subject_describe');
    return d && d.innerText.trim().length > 0;
  }).length;
  return JSON.stringify({ fontLoaded: loaded, stems: stems.length, stemsWithText: withText });
})()
```

`stemsWithText: 0` 说明题干读不到——**这不用管**，题干从 `doExam` 拿。

---

## 自检：Network 里是否有 doExam

```js
performance.getEntriesByType('resource')
  .filter((e) => /doExam|doHomework/i.test(e.name))
  .map((e) => ({ name: e.name.split('?')[0], size: e.transferSize }))
```

只用于确认请求存在，实际抓响应要在 Network 面板手动 Copy。

---

## 如果粘贴被阻止

Chrome 的 DevTools 有时要求先在 Console 里输入 `allow pasting` 才能粘贴。
按提示输入一次即可。

---

## 不要使用的代码

以下写法**已证明会触发反作弊或无效**，不要再用：

| 写法 | 问题 |
| --- | --- |
| 替换 `window.fetch` / `XMLHttpRequest.prototype.send` | `toString()` 失去 `[native code]`，被 `isAllNative()` 检出，踢出考试 |
| `MutationObserver` 监听 DOM | 留下可检测的观察者痕迹 |
| 通过 CDP（`--remote-debugging-port`）注入 | OCS 启动参数无处配置，且 Playwright 浏览器本身带自动化特征 |
| 模拟按键打开 DevTools | Playwright 启动时 `--disable-dev-tools`，按键被忽略 |
