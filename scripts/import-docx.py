#!/usr/bin/env python3
import argparse
import json
import os
import re
import subprocess
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

OPTION_RE = re.compile(r"^([A-H])[\.．、]\s*(.*)$")
QUESTION_RE = re.compile(
    r"^📌\s*(?:(单选|多选|判断|计算分析|计算|大题|案例)[^第\n]*)?第\s*[^\d\n]*\d+\s*题"
)
SECTION_RE = re.compile(r"━━━\s*(.*?)\s*━━━")
TYPE_SECTION_RE = re.compile(r"^📋\s*(单选|多选|判断|计算分析|计算|大题|案例)题")
ANSWER_RE = re.compile(r"^✅\s*(?:(?:正确|参考)答案)?[:：]?\s*(.*)$")
QUESTION_CUE_RE = re.compile(
    r"下列|根据|关于|属于|期间|时间|金额|类型|哪|何|谁|表述|说法|"
    r"正确的是|错误的是|不正确|不属于|有[（(]|则|万元|元|收益率|"
    r"成本|价值|流量|现金|资本|次数|净现值|回收期|利率"
)


def main():
    parser = argparse.ArgumentParser(description="Import a structured wrong-question DOCX into the local app.")
    parser.add_argument("docx", help="Path to the .docx file")
    parser.add_argument("--server", default="http://localhost:3000", help="App server URL")
    parser.add_argument("--bank-name", default="", help="Question bank name")
    parser.add_argument("--dry-run", action="store_true", help="Parse only; do not write to the app")
    args = parser.parse_args()

    docx_path = Path(args.docx).expanduser()
    lines = extract_docx_lines(docx_path)
    bank_name = args.bank_name.strip() or default_bank_name(docx_path)
    questions = parse_questions(lines)

    counts = Counter(question["type"] for question in questions)
    print(f"Parsed {len(questions)} questions from {docx_path.name}")
    print("Type counts:", dict(counts))

    if args.dry_run:
        preview = questions[:3]
        print(json.dumps(preview, ensure_ascii=False, indent=2))
        return

    bank = get_or_create_bank(args.server, bank_name)
    inserted = 0
    skipped = 0

    for chunk in chunked(questions, 40):
        result = request_json(
            f"{args.server}/api/banks/{bank['id']}/questions",
            method="POST",
            payload={"questions": chunk},
        )
        inserted += len(result.get("inserted", []))
        skipped += len(result.get("skipped", []))

    print(f"Imported into bank: {bank['name']}")
    print(f"Inserted: {inserted}")
    print(f"Skipped duplicates: {skipped}")


def extract_docx_lines(path):
    with zipfile.ZipFile(path) as archive:
        xml = archive.read("word/document.xml")
    root = ET.fromstring(xml)
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    lines = []
    for paragraph in root.findall(".//w:p", ns):
        text = "".join(node.text or "" for node in paragraph.findall(".//w:t", ns)).strip()
        if text:
            lines.append(text)
    return lines


def parse_questions(lines):
    blocks = collect_blocks(lines)
    last_answer_index = max((block["answer_index"] for block in blocks if block["answer_index"] is not None), default=-1)
    tail_start = first_option_index_after(lines, last_answer_index)
    tail_groups = collect_option_groups(lines[tail_start:]) if tail_start is not None else []

    truth_groups = [group for group in tail_groups if is_truth_group(group)]
    choice_groups = dedupe_adjacent([group for group in tail_groups if not is_truth_group(group)])
    truth_index = 0
    choice_index = 0
    questions = []

    for block in blocks:
        parsed = parse_block(lines, block, tail_start)
        if not parsed:
            continue

        if parsed["type"] != "essay" and not parsed["options"]:
            if looks_like_judgement(parsed):
                parsed["type"] = "judge"
                parsed["options"] = truth_options()
                parsed["answer"] = [truth_answer(parsed["answer"], parsed["rawAnswer"])]
                if truth_index < len(truth_groups):
                    truth_index += 1
            else:
                if choice_index < len(choice_groups):
                    parsed["options"] = group_to_options(choice_groups[choice_index])
                    choice_index += 1
                else:
                    parsed["options"] = placeholder_options(parsed["answer"])

        if parsed["options"] and is_truth_group([(item["id"], item["text"]) for item in parsed["options"]]):
            parsed["type"] = "judge"
            parsed["answer"] = [truth_answer(parsed["answer"], parsed["rawAnswer"])]

        parsed.pop("rawAnswer", None)
        questions.append(parsed)

    return questions


def collect_blocks(lines):
    section = "single"
    starts = []
    for index, line in enumerate(lines):
        section_match = SECTION_RE.match(line)
        if section_match:
            section = section_type(section_match.group(1))
        type_section_match = TYPE_SECTION_RE.match(line)
        if type_section_match:
            section = section_type(type_section_match.group(1))
        question_match = QUESTION_RE.match(line)
        if question_match:
            starts.append(
                {
                    "start": index,
                    "section": section_type(question_match.group(1)) if question_match.group(1) else section,
                }
            )

    blocks = []
    for position, item in enumerate(starts):
        end = starts[position + 1]["start"] if position + 1 < len(starts) else len(lines)
        answer_index = None
        for index in range(item["start"], end):
            if ANSWER_RE.match(lines[index]):
                answer_index = index
                break
        blocks.append({**item, "end": end, "answer_index": answer_index})
    return blocks


def parse_block(lines, block, tail_start):
    answer_index = block["answer_index"]
    if answer_index is None:
        return None

    block_lines = lines[block["start"] + 1 : block["end"]]
    answer_line = lines[answer_index]
    raw_answer = ANSWER_RE.match(answer_line).group(1).strip()

    category = "未分类"
    content_start = block["start"] + 1
    if block_lines and block_lines[0].startswith("[") and block_lines[0].endswith("]"):
        category = normalize_category(block_lines[0])
        content_start += 1

    stem_lines = []
    inline_options = []
    for index in range(content_start, answer_index):
        option = parse_option(lines[index])
        if option:
            inline_options.append(option)
        else:
            stem_lines.append(lines[index])

    explanation_lines = []
    for index in range(answer_index + 1, block["end"]):
        if tail_start is not None and index >= tail_start:
            break
        line = lines[index]
        if should_skip_explanation_line(line):
            continue
        if parse_option(line):
            continue
        explanation_lines.append(line)

    question_type = block["section"]
    answer = parse_answer(raw_answer)
    if question_type == "single" and len(answer) > 1:
        question_type = "multiple"
    explanation = "\n".join(explanation_lines).strip()
    if question_type == "essay":
        answer = ["\n".join(item for item in [raw_answer, explanation] if item).strip()]

    return {
        "type": question_type,
        "category": category,
        "stem": "\n".join(stem_lines).strip(),
        "options": inline_options,
        "answer": answer,
        "explanation": explanation,
        "source": "manual",
        "rawAnswer": raw_answer,
    }


def section_type(value):
    if not value:
        return "single"
    if "多选" in value:
        return "multiple"
    if "判断" in value:
        return "judge"
    if "计算" in value or "大题" in value or "案例" in value:
        return "essay"
    return "single"


def should_skip_explanation_line(line):
    if line == "📖 解析":
        return True
    if TYPE_SECTION_RE.match(line) or SECTION_RE.match(line):
        return True
    if line.startswith("涵盖："):
        return True
    if re.fullmatch(r"[─━—\-－ ]{6,}", line):
        return True
    return False


def normalize_category(line):
    value = line.strip("[]")
    return re.split(r"\s*[—\-–]\s*", value, maxsplit=1)[0].strip() or "未分类"


def parse_option(line):
    match = OPTION_RE.match(line)
    if not match:
        return None
    return {"id": match.group(1), "text": match.group(2).strip()}


def parse_answer(raw):
    head = re.split(r"[（(【]", raw, maxsplit=1)[0]
    letters = re.findall(r"[A-H]", head.replace("，", ","))
    if letters:
        return letters
    clean = raw.strip()
    return [clean] if clean else []


def first_option_index_after(lines, start):
    for index in range(start + 1, len(lines)):
        if OPTION_RE.match(lines[index]):
            return index
    return None


def collect_option_groups(lines):
    groups = []
    current = []
    for line in lines:
        option = parse_option(line)
        if not option:
            continue
        if option["id"] == "A" and current:
            groups.append(current)
            current = []
        current.append((option["id"], option["text"]))
    if current:
        groups.append(current)
    return groups


def is_truth_group(group):
    if len(group) != 2:
        return False
    first = group[0][1]
    second = group[1][1]
    return ("正确" in first or first == "对") and ("错误" in second or second == "错")


def dedupe_adjacent(groups):
    output = []
    last = None
    for group in groups:
        key = "|".join(f"{letter}.{text}" for letter, text in group)
        if key != last:
            output.append(group)
            last = key
    return output


def group_to_options(group):
    return [{"id": letter, "text": text} for letter, text in group]


def looks_like_judgement(question):
    if question["type"] == "judge":
        return True
    if "（对" in question["rawAnswer"] or "（错" in question["rawAnswer"]:
        return True
    answer = question["answer"]
    stem = question["stem"]
    return (
        len(answer) == 1
        and answer[0] in {"A", "B"}
        and re.search(r"[（(]\s*[)）]", stem) is not None
        and QUESTION_CUE_RE.search(stem) is None
    )


def truth_options():
    return [{"id": "正确", "text": "正确"}, {"id": "错误", "text": "错误"}]


def truth_answer(answer, raw):
    if answer and answer[0] in {"正确", "错误"}:
        return answer[0]
    if "错" in raw:
        return "错误"
    if "对" in raw:
        return "正确"
    first = answer[0] if answer else ""
    return "正确" if first == "A" else "错误"


def placeholder_options(answer):
    max_letter = "D"
    for item in answer:
        if re.fullmatch(r"[A-H]", item) and item > max_letter:
            max_letter = item
    return [
        {"id": chr(code), "text": f"选项 {chr(code)}"}
        for code in range(ord("A"), ord(max_letter) + 1)
    ]


def default_bank_name(path):
    stem = path.stem
    stem = re.sub(r"\(\d+\)$", "", stem)
    return stem


def get_or_create_bank(server, name):
    existing = request_json(f"{server}/api/banks").get("banks", [])
    for bank in existing:
        if bank.get("name") == name:
            return bank
    return request_json(f"{server}/api/banks", method="POST", payload={"name": name})["bank"]


def request_json(url, method="GET", payload=None):
    command = [
        "curl",
        "-sS",
        "--retry",
        "5",
        "--retry-all-errors",
        "--retry-delay",
        "2",
        "--connect-timeout",
        "20",
        "--max-time",
        "120",
        "-w",
        "\n%{http_code}",
        "-X",
        method,
        "-H",
        "Accept: application/json",
    ]
    if payload is not None:
        command.extend([
            "-H",
            "Content-Type: application/json",
            "--data",
            json.dumps(payload, ensure_ascii=False),
        ])
    # When the app has APP_PASSCODE set, pass it as a Bearer token. Feed the
    # header through stdin so the passcode does not show up in `ps` output.
    passcode = os.environ.get("APP_PASSCODE", "").strip()
    header_input = None
    if passcode:
        command.extend(["-H", "@-"])
        header_input = f"Authorization: Bearer {passcode}\n"
    command.append(url)

    completed = subprocess.run(
        command, check=False, capture_output=True, text=True, input=header_input
    )
    if completed.returncode != 0:
        raise RuntimeError(completed.stderr.strip() or f"{method} {url} failed")

    body, _, status_text = completed.stdout.rpartition("\n")
    status = int(status_text.strip() or "0")
    if status < 200 or status >= 300:
        raise RuntimeError(f"{method} {url} failed: {status} {body}")
    return json.loads(body or "{}")


def chunked(items, size):
    for index in range(0, len(items), size):
        yield items[index : index + size]


if __name__ == "__main__":
    main()
