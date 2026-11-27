"""把一场考试的答案合并进 .bak 题库。

用法：
    python merge_into_bank.py --bank PATH [--doexam P] [--page P] [--overwrite] [--init]

流程：
    1. 解析 doexam.json -> 题干 / 选项ID / 题型（阅读理解拆子题）
    2. 按选项 ID 把 page.json 的已选项对齐到题目
    3. 与现有题库按题干指纹去重合并（默认保留原答案）
    4. AES-128-CBC 加密写出，回读校验
"""
import argparse
import datetime
import hashlib
import io
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bak_codec import load_bak, save_bak  # noqa: E402

if sys.stdout.encoding and sys.stdout.encoding.lower() not in ("utf-8", "utf8"):
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

DEF_WS = r"C:\Users\13449\Documents\deepseek-harness\default-workspace"
DEFAULT_DOEXAM = os.path.join(DEF_WS, "doexam.json")
DEFAULT_PAGE = os.path.join(DEF_WS, "page.json")
DEFAULT_HISTORY = os.path.join(DEF_WS, "exam_history.json")

TYPE_CODE = {
    "单选题": "0",
    "多选题": "1",
    "填空题": "2",
    "判断题": "3",
    "阅读理解（选择）/完型填空": "15",
    "简答题": "15",
}


def strip_html(s):
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.I)
    s = re.sub(r"</p>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    s = s.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    return re.sub(r"[ \t]+", " ", s).strip()


def fingerprint(s):
    t = strip_html(s or "").replace("\u00a0", " ")
    t = re.sub(r"[\s\u3000]", "", t)
    t = re.sub(r"[（）()【】\[\]{}<>《》\"'“”‘’·、,，。.．;；:：!！?？\-—_~～]", "", t)
    return t.lower()


def flatten_doexam(raw):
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
                    "type": (c.get("questionType") or {}).get("name", "单选题"),
                    "opts": [{"id": str(o.get("id")), "text": strip_html(o.get("content"))}
                             for o in (c.get("questionOptions") or [])],
                })
        else:
            flat.append({
                "stem": strip_html(q.get("name")),
                "type": (q.get("questionType") or {}).get("name", "单选题"),
                "opts": [{"id": str(o.get("id")), "text": strip_html(o.get("content"))}
                         for o in (q.get("questionOptions") or [])],
            })
    return base, flat


def align_answers(flat, pages):
    """按选项 ID 把页面答案对齐到题目。返回 [(item, unmatched_nums)]。"""
    id2idx = {}
    for i, f in enumerate(flat):
        for o in f["opts"]:
            id2idx.setdefault(o["id"], set()).add(i)

    results = []
    unmatched = []
    for pg in pages:
        pg_ids = {str(o["id"]) for o in pg.get("opts", []) if o.get("id")}
        on_ids = {str(o["id"]) for o in pg.get("opts", []) if o.get("on") and o.get("id")}
        ptype = pg.get("type") or ""

        # 阅读理解：一页含多个子题，按选项 ID 分派
        if ptype.startswith("阅读理解"):
            sub_idx = set()
            for oid in pg_ids:
                sub_idx |= id2idx.get(oid, set())
            for idx in sorted(sub_idx):
                f = flat[idx]
                ans = [o["text"] for o in f["opts"] if o["id"] in on_ids]
                results.append({"stem": f["stem"], "type": f["type"],
                                "opts": [o["text"] for o in f["opts"]], "ans": ans})
            continue

        votes = {}
        for oid in pg_ids:
            for idx in id2idx.get(oid, set()):
                votes[idx] = votes.get(idx, 0) + 1
        if not votes:
            unmatched.append(pg.get("num"))
            continue
        best = max(votes, key=lambda k: votes[k])
        f = flat[best]
        ans = [o["text"] for o in f["opts"] if o["id"] in on_ids]
        results.append({"stem": f["stem"], "type": f["type"],
                        "opts": [o["text"] for o in f["opts"]], "ans": ans})
    return results, unmatched


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bank", required=True)
    ap.add_argument("--doexam", default=DEFAULT_DOEXAM)
    ap.add_argument("--page", default=DEFAULT_PAGE)
    ap.add_argument("--overwrite", action="store_true", help="用本次答案覆盖题库里已有的同题")
    ap.add_argument("--init", action="store_true", help="题库不存在时创建空库")
    ap.add_argument("--history", default=DEFAULT_HISTORY)
    args = ap.parse_args()

    for p in (args.doexam, args.page):
        if not os.path.exists(p):
            print("ERROR: 文件不存在:", p)
            return 2

    base, flat = flatten_doexam(json.load(open(args.doexam, encoding="utf-8")))
    pages = json.load(open(args.page, encoding="utf-8"))
    if isinstance(pages, dict):
        pages = pages.get("items") or pages.get("data") or []

    print("试卷      : %s" % base.get("name"))
    print("examId    : %s" % base.get("id"))
    print("展开后    : %d 条" % len(flat))

    results, unmatched = align_answers(flat, pages)
    no_ans = [i + 1 for i, r in enumerate(results) if not r["ans"]]
    print("对齐成功  : %d 条" % len(results))
    if unmatched:
        print("未对齐题号:", unmatched)
    print("无答案    : %d 条" % len(no_ans))

    # 读题库
    if os.path.exists(args.bank):
        bank = load_bak(args.bank)
    elif args.init:
        bank = []
        print("题库为空，已初始化:", args.bank)
    else:
        print("ERROR: 题库不存在（可用 --init 创建）:", args.bank)
        return 2
    before = len(bank)
    print("现有题库  : %d 条" % before)

    index = {fingerprint(it.get("question")): it for it in bank}

    added = dup = updated = 0
    now = int(datetime.datetime.now().timestamp())
    for r in results:
        k = fingerprint(r["stem"])
        if not k:
            continue
        if k not in index:
            opts = [re.sub(r"\s+", " ", o).strip() for o in r["opts"]]
            item = {
                "type": TYPE_CODE.get(r["type"], "0"),
                "question": re.sub(r"\s+", " ", r["stem"]).strip(),
                "options": opts,
                "answer": [re.sub(r"\s+", " ", a).strip() for a in r["ans"]],
                "createTime": now,
                "key": "",
            }
            index[k] = item
            bank.append(item)
            added += 1
        elif args.overwrite and r["ans"]:
            old = index[k]
            new_ans = [re.sub(r"\s+", " ", a).strip() for a in r["ans"]]
            if [fingerprint(x) for x in (old.get("answer") or [])] != [fingerprint(x) for x in new_ans]:
                old["answer"] = new_ans
                updated += 1
            else:
                dup += 1
        else:
            dup += 1

    # 补 key
    for it in bank:
        if not it.get("key"):
            payload = json.dumps([it.get("type"), it.get("question"), it.get("options") or []],
                                 ensure_ascii=False)
            it["key"] = "ques1_" + hashlib.md5(payload.encode("utf-8")).hexdigest()

    size = save_bak(args.bank, bank)

    # 回读校验
    check = load_bak(args.bank)
    ok = len(check) == len(bank)

    types = {}
    for it in bank:
        types[it.get("type")] = types.get(it.get("type"), 0) + 1
    no_answer_total = sum(1 for it in bank if not it.get("answer"))
    keys_unique = len({it.get("key") for it in bank}) == len(bank)

    print("\n合并      : 新增 %d，重复 %d%s → 合计 %d" % (
        added, dup, ("，覆盖 %d" % updated) if updated else "", len(bank)))
    print("题型      : 单选 %d / 多选 %d / 判断 %d" % (
        types.get("0", 0), types.get("1", 0), types.get("3", 0)))
    print("无答案    : %d 条" % no_answer_total)
    print("key 唯一  :", "是" if keys_unique else "否")
    print("已写入    : %s (%d 字节)" % (args.bank, size))
    print("回读校验  : %s（%d 条）" % ("通过" if ok else "失败", len(check)))

    # 记录历史
    hist = {}
    if os.path.exists(args.history):
        try:
            hist = json.load(open(args.history, encoding="utf-8"))
        except Exception:
            hist = {}
    eids = [str(f.get("eid") or "") for f in flat]
    exam_id = base.get("id") or "?"
    hist[exam_id] = {
        "eid_sig": hashlib.md5("|".join(eids).encode()).hexdigest(),
        "name": base.get("name"),
        "added": added,
        "before": before,
        "after": len(bank),
        "time": datetime.datetime.now().isoformat(timespec="seconds"),
    }
    with open(args.history, "w", encoding="utf-8") as f:
        json.dump(hist, f, ensure_ascii=False, indent=1)
    print("历史记录  :", args.history)

    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
