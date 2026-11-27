# 运行环境

## Python 路径

本机唯一的可用 Python 是 DSH 自带的运行时：

```
C:\Users\13449\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe
```

脚本**只用标准库**（`json` / `re` / `hashlib` / `base64` / `argparse` / `datetime`），
不需要安装任何第三方包——AES 是纯 Python 实现的，见 `scripts/bak_codec.py`。

系统里的 `python` 是 WindowsApps 的占位符，**不能用**。

## 调用方式

```powershell
$py = "C:\Users\13449\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"

# 校验
& $py "C:\Users\13449\Documents\deepseek-harness\default-workspace\skills\zhihuishu-exam-cache\scripts\inspect_exam.py" `
  --bank "C:\Users\13449\Desktop\军事理论-综合题库.bak"

# 合并
& $py "C:\Users\13449\Documents\deepseek-harness\default-workspace\skills\zhihuishu-exam-cache\scripts\merge_into_bank.py" `
  --bank "C:\Users\13449\Desktop\军事理论-综合题库.bak"
```

两个脚本的默认输入路径都是：

```
C:\Users\13449\Documents\deepseek-harness\default-workspace\doexam.json
C:\Users\13449\Documents\deepseek-harness\default-workspace\page.json
```

## 控制台编码

脚本会自动把 stdout 包成 UTF-8，避免中文在 GBK 控制台下报
`UnicodeEncodeError`。如果仍然遇到乱码，用 `| Out-File -Encoding utf8` 转存后再读。

## 历史记录

`merge_into_bank.py` 会把每场的 `examId` / eid 指纹 / 新增数写入：

```
C:\Users\13449\Documents\deepseek-harness\default-workspace\exam_history.json
```

`inspect_exam.py` 读它来判断「这份 doExam 是不是已经处理过了」。
删掉这个文件不影响题库，只是失去重复检测能力。
