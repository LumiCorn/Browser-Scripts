---
name: zhihuishu-exam-cache
description: 智慧树考试答案入库。当爱问答助手无法在考后回看解析、导致题目和答案无法缓存到题库时，用本 skill 手动把「题干 + 已选答案」抓出来，合并进本地 .bak 题库。适用于任意课程、任意场次的智慧树考试或作业。用户说「有新题目了」「更新题库」「把这场考试入库」时使用。
---

# 智慧树考试答案入库

爱问答助手原本靠「考后查看解析」来缓存题目和答案。**但智慧树的考试不允许考后回看题目**，所以答过的题永远进不了它的缓存，下次还得重新搜、继续烧积分。

本 skill 用「接口 + 页面」两条独立数据源手动把题补进题库：

| 数据源 | 拿到什么 | 从哪来 |
|---|---|---|
| `doexam.json` | 题干、选项 ID、题型 | Network 面板里 `doExam` 请求的响应 |
| `page.json` | 每题选了哪个选项 | 考试页 DOM（Console 一条命令） |

两者用**选项 ID** 对齐（不是题号），合并后生成爱问答助手能直接导入的 `.bak`。

> **为什么按选项 ID 对齐**：试卷是随机组卷，选项顺序每次打乱，题号也可能错位。选项 ID 由智慧树题库分配，稳定不变，是唯一可靠的关联键。

---

## 前置条件

- 用户已进入目标考试/作业页，且**已经答完全部题目**
- 浏览器 DevTools 可用
- 本机有一个 Python 环境（路径见 `references/environment.md`）
- 已有一个本地题库 `.bak`（首次建库时可以为空，见「首次建库」）

---

## 操作流程

### 步骤 1：让用户保存 doexam.json

**把下面这段操作说明原样发给用户**（用户是唯一能操作浏览器的人）：

```
请在考试页面按以下步骤操作：

1. F12 打开 DevTools，切到 Network（网络）面板
2. 点左上角 🚫（Clear）清空已有请求
3. 刷新页面（F5），让 doExam 请求重新发出
4. 在筛选框输入 doexam，找到那条请求（响应体通常 40–60 KB）
5. 右键该请求 → Copy → Copy response
6. 粘贴保存到：
   C:\Users\13449\Documents\deepseek-harness\default-workspace\doexam.json
```

> ⚠️ **必须清空后刷新再抓**。否则 Network 里留着的可能是上一场的旧响应，看起来字节数一样但内容是旧的。Agent 在步骤 3 会校验这一点。

### 步骤 2：让用户抓页面答案

**把这段 Console 代码发给用户**，让他在**同一考试页**的 Console 里执行：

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

预期返回形如 `{"total":68,"answered":68}`。

**确认 `total` 和 `answered` 都等于题目数**，再执行下面这条把结果复制出来：

```js
copy(JSON.stringify(window.__pageQ))
```

然后粘贴保存到：

```
C:\Users\13449\Documents\deepseek-harness\default-workspace\page.json
```

> **这段代码只读 DOM**，不点击、不改选项、不碰任何浏览器内置 API，不会触发智慧树的反作弊检测。
> `answered` 小于 `total` 说明有题没选，那几题会以「无答案」跳过，不影响其余题入库。

### 步骤 3：校验两份数据是否是新的一场

**Agent 执行**，确认不是重复处理同一场：

```powershell
$py = "C:\Users\13449\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"
& $py "<skill目录>\scripts\inspect_exam.py"
```

该脚本输出 `examId`、eid 指纹、题目数、以及「页面选项 ID 与 doExam 选项 ID 的交集」。判断依据：

| 现象 | 含义 | 处理 |
|---|---|---|
| examId 与上场不同 | 新一场考试 | 继续 |
| examId 相同但选项 ID 交集 = 全部 | **重复数据** | 告诉用户没有新题，不合并 |
| 选项 ID 交集远小于页面选项数 | 两份数据不匹配 | 让用户重新抓 doExam |

### 步骤 4：合并入库

**Agent 执行**（把题库路径和本次数据作为参数）：

```powershell
& $py "<skill目录>\scripts\merge_into_bank.py" `
  --bank "C:\Users\13449\Desktop\军事理论-综合题库.bak" `
  --doexam "C:\Users\13449\Documents\deepseek-harness\default-workspace\doexam.json" `
  --page   "C:\Users\13449\Documents\deepseek-harness\default-workspace\page.json"
```

脚本会：
1. 展开 `doExam` 里的阅读理解子题
2. 按选项 ID 把页面答案对齐到题目
3. 与现有题库按**题干指纹**去重合并（已有题**保留原答案**，只追加新题）
4. AES-128-CBC 加密写出 `.bak`，并回读校验

### 步骤 5：回报进度

**Agent 按下面的固定格式回复**（见「回报格式」一节）。

---

## 回报格式

每次合并后，**必须**用这个结构回复用户。数字全部来自合并脚本的输出，不要估算：

```
## 本轮结果

**`<题库路径>`**

| 项 | 数值 |
| --- | --- |
| 总条数 | **<旧> → <新>**（新增 <N>，去重 <M>） |
| 文件大小 | <字节> |
| 无答案条目 | <n> |
| key 唯一性 | 通过 / 失败 |
| 回读校验 | 通过 / 失败 |

**题型**：单选 <a>、多选 <b>、判断 <c>

## 本场对齐情况

- `doExam` 展开后 **<n> 条**，与 `page.json` 对齐 **<m> 条**
- 未对齐题号：<列表或「无」>

## 累计（N 场）

| 场次 | examId | 新增 | 累计 | 覆盖率 |
| --- | --- | --- | --- | --- |
| ... | ... | ... | ... | ... |

## 趋势

<cc> → <cc> → <cc>

<一句话说明收敛情况；新增数持续下降说明题库正在覆盖完整个题目池>
```

**覆盖率**计算方法见 `references/metrics.md`。

---

## 首次建库（还没有题库时）

如果用户手上没有题库文件，先建一个空库再合并：

```powershell
& $py "<skill目录>\scripts\merge_into_bank.py" `
  --bank "C:\Users\13449\Desktop\新建题库.bak" --init `
  --doexam "..." --page "..."
```

`--init` 会创建一个空数组再走正常合并流程。

---

## 关键约束

1. **不要动浏览器**。抓数据全部靠用户手动操作，Agent 只读已保存的 json 文件。历史上尝试注入 CDP、模拟按键、劫持网络接口的做法全部失败或触发反作弊，**不要重试**。
2. **不要在考试进行中抓数据**。部分考试有切屏/DevTools 检测，考试期间开 DevTools 有风险。**考完再抓**。
3. **必须校验 `examId`**。同一场重复处理不会出错（去重会挡住），但会浪费一次用户操作，而且会让「新增 0」的回报显得像故障。
4. **默认不覆盖已有答案**。题库里已有的相同题目保留原答案；如需覆盖，加 `--overwrite`。**不要擅自覆盖**——不同学生同一题选不同答案时，原有答案可能是对的。
5. **题干读不到不是 bug**。有些页面的题干用 `customWorkTestFont` 渲染且字体加载失败，`.subject_describe` 是空的。这种情况**必须靠 doExam 拿题干**，DOM 里没有。
6. **页面答案必须在页面还开着时抓**。`page.json` 每场覆盖，页面关了就没了。

---

## 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| `answered` 远小于 `total` | 有题没选，或页面没渲染完 | 等页面加载完再跑；没选的题会被跳过 |
| 选项 ID 交集很小 | doExam 是旧场的 | 让用户清空 Network 后刷新重抓 |
| `doExam` 找不到请求 | 页面命中缓存，没发请求 | 用无痕窗口重开，或禁用缓存后刷新 |
| 合并后新增 0 | 这场题都在题库里了 | 正常，说明题库已覆盖 |
| 题库里题目对不上页面 | 题库本身混了别的课程 | 确认用户指定的是哪门课的题库 |

---

## 参考文件

| 文件 | 内容 |
| --- | --- |
| `references/environment.md` | Python 路径、AES 依赖、脚本调用方式 |
| `references/bak-format.md` | `.bak` 文件格式与加密参数 |
| `references/metrics.md` | 覆盖率计算与进度追踪 |
| `references/console-snippets.md` | 全部 Console 代码（可直接复制给用户） |
| `scripts/inspect_exam.py` | 校验两份数据是否匹配、是否为新场 |
| `scripts/merge_into_bank.py` | 合并入库主脚本 |
