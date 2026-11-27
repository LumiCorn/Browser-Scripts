"""校验 doexam.json 与 page.json 是否匹配、是否为新的一场考试。

用法：
    python inspect_exam.py [--doexam PATH] [--page PATH] [--bank PATH] [--history PATH]

输出：
    examId / eid 指纹 / 题目数 / 选项 ID 交集 / 覆盖率 / 是否与上次相同
"""
import argparse
import hashlib
import io
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bak_codec import load_bak  # noqa: E402

if sys.stdout.encoding and sys.stdout.encoding.lower() not in ("utf-8", "utf8"):
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

DEF_WS = r"C:\Users\13449\Documents\deepseek-harness\default-workspace"
DEFAULT_DOEXAM = os.path.join(DEF_WS, "doexam.json")
DEFAULT_PAGE = os.path.join(DEF_WS, "page.json")
DEFAULT_HISTORY = os.path.join(DEF_WS, "exam_history.json")


def strip_html(s):
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.I)
    s = re.sub(r"</p>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    s = s.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    return re.sub(r"[ \t]+", " ", s).strip()


def fingerprint(s):
    """题干指纹：去 HTML / 空白 / 中英文标点，转小写。"""
    t = strip_html(s or "").replace("\u00a0", " ")
    t = re.sub(r"[\s\u3000]", "", t)
    t = re.sub(r"[（）()【】\[\]{}<>《》\"'“”‘’·、,，。.．;；:：!！?？\-—_~～]", "", t)
    return t.lower()


def flatten_doexam(raw):
    """把 doExam 展开成 [{'stem','type','opts':[{'id','text'}],'eid'}]，阅读理解拆子题。"""
    base = raw.get("rt", {}).get("examBase") or raw.get("examBase") or {}
    qs = []
    for part in base.get("workExamParts") or []:
        qs.extend(part.get("questionDtos") or [])

    flat = []
    for q in qs:
        children = q.get("questionChildrens") or []
        if children:
            parent = strip_html(q.get("name"))
            for c in children:
                flat.append({
                    "stem": (parent + "\n" + strip_html(c.get("name"))).strip(),
                    "short": strip_html(c.get("name")),
                    "parent": parent,
                    "type": (c.get("questionType") or {}).get("name", "单选题"),
                    "opts": [{"id": str(o.get("id")), "text": strip_html(o.get("content"))}
                             for o in (c.get("questionOptions") or [])],
                    "eid": c.get("eid"),
                })
        else:
            flat.append({
                "stem": strip_html(q.get("name")),
                "short": strip_html(q.get("name")),
                "parent": "",
                "type": (q.get("questionType") or {}).get("name", "单选题"),
                "opts": [{"id": str(o.get("id")), "text": strip_html(o.get("content"))}
                         for o in (q.get("questionOptions") or [])],
                "eid": q.get("eid"),
            })
    return base, flat


def eid_signature(flat):
    eids = [str(f.get("eid") or "") for f in flat]
    return hashlib.md5("|".join(eids).encode()).hexdigest()


def load_history(path):
    if os.path.exists(path):
        try:
            return json.load(open(path, encoding="utf-8"))
        except Exception:
            return {}
    return {}


def save_history(path, hist):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(hist, f, ensure_ascii=False, indent=1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--doexam", default=DEFAULT_DOEXAM)
    ap.add_argument("--page", default=DEFAULT_PAGE)
    ap.add_argument("--bank", default="")
    ap.add_argument("--history", default=DEFAULT_HISTORY)
    args = ap.parse_args()

    if not os.path.exists(args.doexam):
        print("ERROR: doexam 文件不存在:", args.doexam)
        return 2
    if not os.path.exists(args.page):
        print("ERROR: page 文件不存在:", args.page)
        return 2

    raw = json.load(open(args.doexam, encoding="utf-8"))
    base, flat = flatten_doexam(raw)
    pages = json.load(open(args.page, encoding="utf-8"))
    if isinstance(pages, dict):
        pages = pages.get("items") or pages.get("data") or []

    eid_sig = eid_signature(flat)
    exam_id = base.get("id") or "?"

    print("=" * 60)
    print("examId      :", exam_id)
    print("试卷名      :", base.get("name"))
    print("题目数      :", base.get("problemNum"))
    print("展开后      :", len(flat), "条（含阅读理解子题）")
    print("eid 指纹    :", eid_sig)
    print("page 条数   :", len(pages), "| 有答案:",
          sum(1 for q in pages if any(o.get("on") for o in q.get("opts", []))))

    # 选项 ID 交集 —— 判断两份数据是否属于同一场
    page_ids, doexam_ids = set(), set()
    for q in pages:
        for o in q.get("opts", []):
            if o.get("id"):
                page_ids.add(str(o["id"]))
    for f in flat:
        for o in f["opts"]:
            if o.get("id"):
                doexam_ids.add(o["id"])
    inter = page_ids & doexam_ids
    print("选项 ID     : page %d / doexam %d / 交集 %d" % (len(page_ids), len(doexam_ids), len(inter)))

    dup = False
    hist = load_history(args.history)
    prev = hist.get(exam_id)
    if prev and prev.get("eid_sig") == eid_sig:
        dup = True
        print("\n⚠️  该 examId 与 eid 指纹与上次处理的一致 —— 这是重复数据。")
    if page_ids and len(inter) < len(page_ids) * 0.9:
        print("\n⚠️  选项 ID 交集只占页面的 %.0f%%，两份数据可能不匹配（doExam 可能是旧场的）。"
              % (len(inter) * 100.0 / len(page_ids)))

    # 覆盖情况
    if args.bank and os.path.exists(args.bank):
        bank = load_bak(args.bank)
        bfp = {fingerprint(it.get("question")) for it in bank}
        hit = sum(1 for f in flat if fingerprint(f["stem"]) in bfp)
        print("\n题库        :", len(bank), "条")
        print("已覆盖      : %d / %d (%.0f%%)" % (hit, len(flat), hit * 100.0 / len(flat)))
        print("需新增      :", len(flat) - hit, "条")

    print("\n是否可合并  :", "否（重复数据）" if dup else "是")
    print("=" * 60)
    return 0


if __name__ == "__main__":
    sys.exit(main())
