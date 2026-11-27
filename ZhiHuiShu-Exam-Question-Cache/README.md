# 智慧树考试题库缓存

**把爱问答助手答过的题目批量存进本地题库。** 适用于智慧树（知到）的考试与作业。

> ⚠️ 这里**不是**浏览器脚本，是一套手动操作流程 + 本地工具。
> 之前那个油猴脚本（v1 → v3）已废弃移除，原因见文末。

---

## 为什么需要它

爱问答助手原本靠「考后查看解析」把题目和答案写进题库。但智慧树的正式考试**不允许考后回看题目**，
所以答过的题永远进不了它的缓存——下次遇到同样的题，还得重新在线搜索、继续消耗额度。

这套流程解决的就是这个缺口：**把你在考场上实际选过的答案，手动补进题库**。

---

## 核心思路

两路独立数据源，用**选项 ID** 对齐：

| 数据源 | 拿到什么 | 从哪来 |
| --- | --- | --- |
| `doexam.json` | 题干、选项 ID、题型 | Network 面板里 `doExam` 请求的响应 |
| `page.json` | 每题选了哪个选项 | 考试页 Console 一条命令 |

**为什么按选项 ID 而不是题号**：随机组卷每次打乱选项顺序，题号也可能错位；
选项 ID 由智慧树题库分配，稳定不变，是唯一可靠的关联键。

合并产物是 `.bak`，可直接用爱问答助手「题库 → 备份文件(.bak)」导入。

---

## 使用流程

```
① 答完题，Network 里导出 doExam 响应 → doexam.json
② Console 跑一条命令导出页面答案   → page.json
③ 命令行合并两个文件 → 更新后的 .bak
④ 在爱问答助手里导入 .bak
```

详细操作见 [SKILL.md](SKILL.md)，两段要手动执行的代码见
[references/console-snippets.md](references/console-snippets.md)。

---

## 目录结构

```
ZhiHuiShu-Exam-Question-Cache/
├── README.md                          # 本文件
├── SKILL.md                           # 完整操作流程（给 AI 代理或自己照做）
├── references/
│   ├── environment.md                 # Python 路径与调用方式
│   ├── bak-format.md                  # .bak 文件格式与加密参数
│   ├── metrics.md                     # 覆盖率算法与进度解读
│   └── console-snippets.md            # 全部 Console 代码
└── scripts/
    ├── bak_codec.py                   # AES-128-CBC（纯标准库，无依赖）
    ├── inspect_exam.py                # 校验数据、检测重复场次
    └── merge_into_bank.py             # 合并入库主脚本
```

---

## 快速开始

需要 Python 3（只用标准库）。脚本默认输入路径：

```
doexam.json  →  <workspace>/doexam.json
page.json    →  <workspace>/page.json
```

**校验两份数据**：

```bash
python scripts/inspect_exam.py --bank "C:\Users\你\Desktop\题库.bak"
```

**合并入库**：

```bash
python scripts/merge_into_bank.py --bank "C:\Users\你\Desktop\题库.bak"
```

**首次建库**（还没有 bak 时）：

```bash
python scripts/merge_into_bank.py --bank "C:\Users\你\Desktop\新题库.bak" --init
```

合并脚本会自动：
1. 展开 `doExam` 里的阅读理解子题
2. 按选项 ID 把页面答案对齐到题目
3. 与现有题库按题干指纹去重（**已有题保留原答案**，只追加新题）
4. 加密写出并回读校验

---

## 效果参考

军事理论-综合版这门课跑了 7 场，题库收敛过程：

| 场次 | 新增 | 累计 | 本场覆盖率 |
| --- | --- | --- | --- |
| 1 | 76 | 76 | — |
| 2 | 49 | 125 | 64% |
| 3 | 37 | 162 | 51% |
| 4 | 33 | 195 | 57% |
| 5 | 16 | 211 | 79% |
| 6 | 13 | 224 | 83% |
| 7 | 9 | 233 | 88% |

新增数 `76 → 49 → 37 → 33 → 16 → 13 → 9`，持续收敛。
覆盖率 80% 以上时，学生考这门课八成的题能直接命中本地缓存，几乎不再消耗额度。

---

## 重要约束

| 约束 | 说明 |
| --- | --- |
| **考完再抓** | 考试期间开 DevTools 可能被算作异常，有切屏检测的考试尤其注意 |
| **不要改浏览器 API** | 替换 `fetch` / `XMLHttpRequest` 会被 `isAllNative()` 检测出来 |
| **页面答案要及时抓** | `page.json` 每场覆盖，页面关了数据就没了 |
| **默认不覆盖答案** | 同题不同学生选不同答案时，原有答案可能才是对的 |

---

## 为什么废弃了浏览器脚本

之前的方案是做一个油猴脚本（`zhihuishu-exam-answer-merger.user.js`），
自动扫描页面并记录答案。三个版本都没能正常工作：

| 版本 | 做法 | 结果 |
| --- | --- | --- |
| v1 | 拦截 `fetch` / `XHR` 读取 `doExam` 响应 | 被 `isAllNative()` 检出，**踢出考试页** |
| v2 | 改为 DOM 扫描 + 手动记录 | 只能扫到当前题，题干读不到 |
| v3 | 去掉网络拦截，0.3s 轮询 | 部分页面题干根本不在 DOM 里（`customWorkTestFont` 渲染失败），**记录 0 题** |

根本原因是页面把题干放在字体渲染层，DOM 里是空的，
只能从 `doExam` 接口拿——而拦截接口必然触发反作弊。

所以最终改为**人工操作 + 本地合并**：不动浏览器、不碰任何 API，稳定性最高。

---

## 许可证

MIT
