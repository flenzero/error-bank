#!/usr/bin/env python3
import argparse
import difflib
import json
import re
import uuid
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path


OPTION_RE = re.compile(r"^\s*([A-Ha-h])\s*[\.．、:：)）]\s*(.+)$")
ANSWER_RE = re.compile(r"^【(?:正确答案|答案|参考答案)】\s*(.*)$")
KNOWLEDGE_RE = re.compile(r"^【知识点】\s*(.*)$")
EXPLANATION_RE = re.compile(r"^【解析】\s*(.*)$")
SECTION_RE = re.compile(
    r"^[一二三四五六七八九十]+[、.]\s*"
    r"(单选|单项选择|多选|多项选择|判断|简答|计算|综合|大题|案例)"
)
SECTION_LINE_RE = re.compile(r"^[一二三四五六七八九十]+[、.]\s*.*题")
NUMBERED_QUESTION_RE = re.compile(r"^(\d{1,3})\s*[.．、]\s*(.+)$")
TYPED_QUESTION_RE = re.compile(
    r"^第\s*(\d{1,3})\s*题(?:[（(](.*?)[)）])?\s*(.*)$"
)

QUESTION_TYPE_LABEL = {
    "single": "单选",
    "multiple": "多选",
    "judge": "判断",
    "essay": "大题",
}

DEFAULT_DOCS = [
    {
        "path": "/Users/TJ/Desktop/财务错题库/财务管理20260728095920.docx",
        "bank_id": "bank-finance-20260728-completed",
        "bank_name": "财务管理20260728095920（补全版）",
    },
    {
        "path": "/Users/TJ/Desktop/财务错题库/经济法_20260730_102259.docx",
        "bank_id": "bank-economic-law-20260730-completed",
        "bank_name": "经济法_20260730_102259（补全版）",
    },
]


# Source line -> options. These are the items that were absent from the DOCX and
# could not be copied from a complete duplicate question in the same document.
MANUAL_COMPLETED_OPTIONS = {
    572: {
        "method": "generated",
        "options": [
            ("A", "30日"),
            ("B", "45日"),
            ("C", "60日"),
            ("D", "90日"),
        ],
    },
    582: {
        "method": "generated",
        "options": [
            ("A", "审计委员会由董事组成，可以按照公司章程规定行使监事会职权"),
            ("B", "公司在董事会中设置审计委员会的，可以不设监事会或者监事"),
            ("C", "审计委员会成员均可以兼任公司高级管理人员"),
            ("D", "股份有限公司审计委员会成员为3名以上"),
        ],
    },
    587: {
        "method": "generated",
        "options": [
            ("A", "出资日期届满之日"),
            ("B", "催缴书载明的宽限期届满之日"),
            ("C", "公司发出失权通知之日"),
            ("D", "股东收到失权通知之日"),
        ],
    },
    592: {
        "method": "generated",
        "options": [
            ("A", "甲承担出资责任"),
            ("B", "乙承担出资责任"),
            ("C", "甲、乙对出资承担连带责任"),
            ("D", "乙先承担出资责任，不足部分再由甲补足"),
        ],
    },
    597: {
        "method": "generated",
        "options": [
            ("A", "3个月"),
            ("B", "5个月"),
            ("C", "6个月"),
            ("D", "1年"),
        ],
    },
    602: {
        "method": "generated",
        "options": [
            ("A", "监事的任期每届为5年"),
            ("B", "监事会主席由全体监事三分之二以上选举产生"),
            ("C", "董事、高级管理人员可以兼任监事"),
            ("D", "监事会应当包括股东代表和适当比例的职工代表，其中职工代表比例不得低于三分之一"),
        ],
    },
    607: {
        "method": "generated",
        "options": [
            ("A", "董事会成员人数必须为3人至13人"),
            ("B", "董事会会议应有过半数的董事出席方可举行"),
            ("C", "董事会决议只需经出席会议的董事过半数通过"),
            ("D", "董事任期每届不得超过5年"),
        ],
    },
    612: {
        "method": "generated",
        "options": [
            ("A", "甲公司不设股东会，由履行出资人职责的机构行使股东会职权"),
            ("B", "甲公司董事会可以自行决定公司合并事项"),
            ("C", "甲公司董事会成员全部由履行出资人职责的机构委派"),
            ("D", "甲公司经理必须由履行出资人职责的机构直接聘任"),
        ],
    },
    617: {
        "method": "generated",
        "options": [
            ("A", "发起人持有的本公司股份，自公司成立之日起1年内不得转让"),
            ("B", "董事离职后3个月内不得转让其所持有的本公司股份"),
            ("C", "公司公开发行股份前已发行的股份，自公司股票上市交易之日起6个月内不得转让"),
            ("D", "股份有限公司股东转让股份应当经其他股东过半数同意"),
        ],
    },
    622: {
        "method": "generated",
        "options": [
            ("A", "公司名称和住所"),
            ("B", "公司经营范围"),
            ("C", "董事长姓名"),
            ("D", "公司注册资本"),
        ],
    },
    627: {
        "method": "generated",
        "options": [
            ("A", "孙某独自补足30万元，其他股东均不承担责任"),
            ("B", "孙某补足差额，设立时的其他股东张某、赵某承担连带责任"),
            ("C", "孙某与新加入的股东李某承担连带责任"),
            ("D", "公司只能要求评估机构承担赔偿责任"),
        ],
    },
    632: {
        "method": "generated",
        "options": [
            ("A", "最近一年在该上市公司附属企业任职的人员"),
            ("B", "持有该上市公司5%以上股份的股东单位任职人员的近亲属"),
            ("C", "正在为该上市公司提供法律服务的律师"),
            ("D", "与该上市公司及其主要股东不存在利害关系且符合任职条件的会计专业人士"),
        ],
    },
    637: {
        "method": "generated",
        "options": [
            ("A", "曾因交通肇事被判处刑罚，执行期满已逾6年的人"),
            ("B", "曾担任破产清算公司董事但对该公司破产不负个人责任的人"),
            ("C", "个人所负较大债务尚未到期的人"),
            ("D", "因贪污被判处刑罚，执行期满未逾5年的人"),
        ],
    },
    687: {
        "method": "generated",
        "options": [
            ("A", "转移登记"),
            ("B", "预告登记"),
            ("C", "变更登记"),
            ("D", "更正登记"),
        ],
    },
    692: {
        "method": "generated",
        "options": [
            ("A", "A市"),
            ("B", "Q市"),
            ("C", "B市"),
            ("D", "合同未成立"),
        ],
    },
    722: {
        "method": "generated",
        "options": [
            ("A", "争议标的为给付货币的，接受货币一方所在地为合同履行地"),
            ("B", "财产租赁合同一律以出租人住所地为合同履行地"),
            ("C", "合同没有实际履行的，一律以合同签订地为合同履行地"),
            ("D", "合同对履行地点有约定的，可以不从其约定"),
        ],
    },
    737: {
        "method": "generated",
        "options": [
            ("A", "7月4日"),
            ("B", "7月5日"),
            ("C", "7月7日"),
            ("D", "7月15日"),
        ],
    },
    777: {
        "method": "ocr",
        "options": [
            ("A", "试用买卖的买受人在试用期内可以购买标的物，也可以拒绝购买"),
            ("B", "试用期限届满，买受人对是否购买标的物未作表示的，视为拒绝购买"),
            ("C", "试用买卖的当事人没有约定使用费或者约定不明确，出卖人无权主张买受人支付使用费"),
            ("D", "标的物在试用期内毁损、灭失的风险由出卖人承担"),
        ],
    },
    782: {
        "method": "ocr",
        "options": [
            ("A", "100万元"),
            ("B", "80万元"),
            ("C", "60万元"),
            ("D", "90万元"),
        ],
    },
    787: {
        "method": "ocr",
        "options": [
            ("A", "16万元"),
            ("B", "11万元"),
            ("C", "10万元"),
            ("D", "8万元"),
        ],
    },
    792: {
        "method": "ocr",
        "options": [
            ("A", "不得超过违约一方订立合同时预见到或者应当预见到的因违约造成的损失"),
            ("B", "不得超过违约一方违约时预见到或者应当预见到的因违约造成的损失"),
            ("C", "不得超过守约一方订立合同时预见到或者应当预见到的因违约造成的损失"),
            ("D", "不得超过守约一方因对方违约预见到或者应当预见到的因违约造成的损失"),
        ],
    },
    797: {
        "method": "generated",
        "options": [
            ("A", "出租人将房屋出售给自己的侄子"),
            ("B", "出租人将房屋出售给自己的父母"),
            ("C", "出租人将房屋出售给自己的兄弟姐妹"),
            ("D", "房屋按份共有人主张购买该房屋"),
        ],
    },
    802: {
        "method": "ocr",
        "options": [
            ("A", "王某的价款返还请求权"),
            ("B", "乙银行的抵押权"),
            ("C", "丙公司的建设工程价款优先受偿权"),
            ("D", "丁公司的建材款请求权"),
        ],
    },
    807: {
        "method": "ocr",
        "options": [
            ("A", "该合同效力待定"),
            ("B", "陈某享有催告权"),
            ("C", "在吴某追认前，陈某有权撤销该合同"),
            ("D", "若吴某未追认，陈某的损失由张某与陈某按各自过错承担相应责任"),
        ],
    },
    812: {
        "method": "ocr",
        "options": [
            ("A", "受赠人有法律规定的忘恩行为时，即使赠与具有救灾性质，赠与人也可以撤销赠与"),
            ("B", "受赠人严重侵害赠与人的近亲属的，赠与人不得以此为由撤销赠与"),
            ("C", "赠与人因受赠人的侵害行为而死亡的，赠与人的继承人行使撤销权的期间为1年"),
            ("D", "只要赠与财产的权属尚未转移，赠与人即可撤销赠与"),
        ],
    },
    817: {
        "method": "ocr",
        "options": [
            ("A", "丙公司保证担保的主债权为300万元"),
            ("B", "丙公司保证担保的主债权为500万元"),
            ("C", "丙公司保证担保的主债权为600万元"),
            ("D", "因延长还款期限未经丙公司同意，丙公司不再承担保证责任"),
        ],
    },
    822: {
        "method": "ocr",
        "options": [
            ("A", "承租人依赖出租人的技能确定租赁物，租赁物不符合约定的，出租人应承担责任"),
            ("B", "出租人根据承租人对出卖人、租赁物的选择订立买卖合同后，可以自行变更与承租人有关的合同内容"),
            ("C", "承租人占有租赁物期间，租赁物造成第三人人身伤害的，出租人应承担责任"),
            ("D", "出租人对租赁物享有的所有权，不论是否登记，均可对抗善意第三人"),
        ],
    },
    827: {
        "method": "ocr",
        "options": [
            ("A", "2月4日，1000台彩电所有权转移"),
            ("B", "3月5日，1000台彩电所有权转移"),
            ("C", "3月5日，500台彩电所有权转移"),
            ("D", "5月6日，1000台彩电所有权转移"),
        ],
    },
    1396: {
        "method": "generated",
        "options": [
            ("A", "股份有限公司可以采取发起设立或者募集设立的方式"),
            ("B", "以发起设立方式设立股份有限公司的，发起人只需认购公司章程规定股份总数的一部分"),
            ("C", "以募集设立方式设立股份有限公司的，发起人认购的股份不得少于公司章程规定股份总数的35%，法律另有规定的除外"),
            ("D", "发起人应当在公司成立前按照其认购的股份缴纳股款"),
        ],
    },
    1411: {
        "method": "generated",
        "options": [
            ("A", "人民法院强制执行张某股权时，无须通知公司及全体股东"),
            ("B", "其他股东在同等条件下享有优先购买权"),
            ("C", "其他股东自人民法院通知之日起满20日不行使优先购买权的，视为放弃优先购买权"),
            ("D", "股权被强制执行后，公司无须办理股东名册和登记事项变更"),
        ],
    },
    1416: {
        "method": "generated",
        "options": [
            ("A", "股东会作出增加注册资本的决议"),
            ("B", "公司连续5年不向股东分配利润，而该5年连续盈利且符合分配利润条件"),
            ("C", "股东会作出发行公司债券的决议"),
            ("D", "公司合并、分立、转让主要财产"),
        ],
    },
    1421: {
        "method": "generated",
        "options": [
            ("A", "股份有限公司可以在董事会中设置由董事组成的审计委员会，行使监事会职权"),
            ("B", "设置审计委员会的，可以不设监事会或者监事"),
            ("C", "审计委员会成员为3名以上，过半数成员不得在公司担任除董事以外的其他职务"),
            ("D", "董事会成员中的职工代表可以成为审计委员会成员"),
        ],
    },
    1426: {
        "method": "generated",
        "options": [
            ("A", "股东未按期缴纳出资，公司可以书面催缴，宽限期不得少于60日"),
            ("B", "宽限期届满仍未履行出资义务的，公司经董事会决议可以向该股东发出失权通知"),
            ("C", "股东自宽限期届满之日起当然丧失其未缴纳出资的股权"),
            ("D", "股东丧失的股权无需依法转让或者注销"),
        ],
    },
    1431: {
        "method": "generated",
        "options": [
            ("A", "股东无偿使用公司资金或者财产，且不作财务记载"),
            ("B", "股东用公司资金偿还股东债务，且不作财务记载"),
            ("C", "公司与股东使用同一办公地址"),
            ("D", "股东依法参与公司经营管理"),
        ],
    },
    1436: {
        "method": "generated",
        "options": [
            ("A", "代表十分之一以上表决权的股东提议召开"),
            ("B", "1名董事提议召开"),
            ("C", "监事会提议召开"),
            ("D", "代表5%表决权的股东提议召开"),
        ],
    },
    1441: {
        "method": "generated",
        "options": [
            ("A", "股东未按期足额缴纳公司章程规定的出资"),
            ("B", "制作虚假财务会计报表虚增利润进行分配"),
            ("C", "通过虚构债权债务关系将出资转出"),
            ("D", "利用关联交易将出资转出"),
        ],
    },
    1446: {
        "method": "generated",
        "options": [
            ("A", "股东可以用劳务作价出资"),
            ("B", "股东可以用货币出资"),
            ("C", "股东可以用实物、知识产权、土地使用权等可用货币估价并可依法转让的非货币财产出资"),
            ("D", "以非货币财产出资的，应当评估作价、核实财产，不得高估或者低估作价"),
        ],
    },
    1476: {
        "method": "generated",
        "options": [
            ("A", "采用合同示范文本订立的条款一律不属于格式条款"),
            ("B", "提供格式条款的一方应当遵循公平原则确定当事人之间的权利和义务"),
            ("C", "提供格式条款的一方应当采取合理方式提示对方注意免除或者限制其责任等与对方有重大利害关系的条款"),
            ("D", "提供格式条款的一方未履行提示或者说明义务的，该格式条款当然无效"),
        ],
    },
    1481: {
        "method": "generated",
        "stem": "根据合同法律制度的规定，在订立合同过程中应承担缔约过失责任的情形有（　　）。",
        "options": [
            ("A", "假借订立合同，恶意进行磋商"),
            ("B", "有其他违背诚信原则的行为"),
            ("C", "故意隐瞒与订立合同有关的重要事实或者提供虚假情况"),
            ("D", "因重大误解订立合同"),
        ],
    },
    1491: {
        "method": "generated",
        "options": [
            ("A", "以定金未按约定数额交付为由，请求确认定金合同未生效"),
            ("B", "请求甲公司承担违约责任"),
            ("C", "请求甲公司双倍返还定金"),
            ("D", "定金不足以弥补损失时，请求赔偿超过定金数额部分的损失"),
        ],
    },
    1516: {
        "method": "generated",
        "options": [
            ("A", "丙公司单方出具保函，乙公司接收且未提出异议的，保证合同不成立"),
            ("B", "主合同变更加重债务人责任，未经保证人书面同意的，保证人对加重部分不承担保证责任"),
            ("C", "保证合同未约定保证方式的，丙公司应承担连带责任保证"),
            ("D", "未约定保证期间的，保证期间为主债务履行期限届满之日起6个月"),
        ],
    },
    1521: {
        "method": "ocr",
        "options": [
            ("A", "人民法院受理债务人破产案件，中止执行程序"),
            ("B", "债务人下落不明，且无财产可供执行"),
            ("C", "债权人有证据证明债务人丧失履行债务能力"),
            ("D", "保证人以书面形式放弃先诉抗辩权"),
        ],
    },
    1556: {
        "method": "ocr",
        "options": [
            ("A", "当事人一方明确表示不能完全履行合同义务的"),
            ("B", "当事人一方明确表示不履行合同义务的"),
            ("C", "当事人一方以自己的行为表明不履行合同义务的"),
            ("D", "当事人一方以自己的行为表明迟延履行合同义务的"),
        ],
    },
}


def normalize_text(value):
    return re.sub(r"[^\w\u4e00-\u9fff]+", "", value).lower()


def comparison_text(question):
    option_text = "".join(f"{item['id']}{item['text']}" for item in question["options"])
    return normalize_text(f"{question['stem']}{option_text}")


def similarity_score(left, right):
    left = normalize_text(left)
    right = normalize_text(right)
    if not left and not right:
        return 1
    if not left or not right:
        return 0
    if left == right:
        return 1

    max_length = max(len(left), len(right))
    if abs(len(left) - len(right)) > max_length * 0.35:
        return 0

    previous = list(range(len(right) + 1))
    current = [0] * (len(right) + 1)

    for row in range(1, len(left) + 1):
        current[0] = row
        for column in range(1, len(right) + 1):
            substitution_cost = 0 if left[row - 1] == right[column - 1] else 1
            current[column] = min(
                previous[column] + 1,
                current[column - 1] + 1,
                previous[column - 1] + substitution_cost,
            )
        previous, current = current, previous

    return max(0, 1 - previous[len(right)] / max_length)


def find_duplicate_question(candidate, existing, threshold=0.97):
    candidate_fingerprint = comparison_text(candidate)
    best = None
    for question in existing:
        existing_fingerprint = question.get("fingerprint") or comparison_text(question)
        similarity = (
            1
            if candidate_fingerprint == existing_fingerprint
            else similarity_score(candidate_fingerprint, existing_fingerprint)
        )
        if similarity >= threshold and (best is None or similarity > best["similarity"]):
            best = {
                "question": question,
                "similarity": similarity,
            }
    return best


def sql_string(value):
    return "'" + value.replace("'", "''") + "'"


def json_string(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def source_uuid(*parts):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "::".join(str(part) for part in parts)))


def section_type(value):
    if not value:
        return None
    if "多" in value:
        return "multiple"
    if "判断" in value:
        return "judge"
    if any(token in value for token in ["简答", "计算", "综合", "大题", "案例"]):
        return "essay"
    if "单" in value:
        return "single"
    return None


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


def find_question_starts(lines):
    section = None
    starts = []
    for index, line in enumerate(lines):
        section_match = SECTION_RE.match(line)
        if section_match:
            section = section_type(section_match.group(1))
            continue

        typed_match = TYPED_QUESTION_RE.match(line)
        if typed_match and (typed_match.group(2) or section):
            starts.append(
                {
                    "start": index,
                    "type": section_type(typed_match.group(2)) or section,
                    "number": typed_match.group(1),
                    "first": typed_match.group(3).strip(),
                }
            )
            continue

        numbered_match = NUMBERED_QUESTION_RE.match(line)
        if numbered_match and section and not OPTION_RE.match(line):
            starts.append(
                {
                    "start": index,
                    "type": section,
                    "number": numbered_match.group(1),
                    "first": numbered_match.group(2).strip(),
                }
            )
    return starts


def parse_answer(raw, question_type):
    clean = raw.strip().replace("，", ",").replace("、", ",").replace(" ", "").upper()
    if question_type == "judge":
        if "错" in clean or "错误" in clean or clean == "B":
            return ["错误"]
        if "对" in clean or "正确" in clean or clean == "A":
            return ["正确"]
        return []
    letters = re.findall(r"[A-H]", clean)
    return letters or ([raw.strip()] if raw.strip() else [])


def looks_like_judge(stem, raw_answer, question_type, options):
    if question_type == "judge":
        return True
    if options:
        return False
    answer = parse_answer(raw_answer, "single")
    if len(answer) != 1 or answer[0] not in {"A", "B"}:
        return False
    if not re.search(r"[（(]\s*[)）]", stem):
        return False
    choice_cues = (
        r"根据|下列|各项中|的是|正确的是|错误的是|不正确|不属于|"
        r"属于.*的是|哪|何|期限|期间|时间|地点|履行地|金额|主体|"
        r"方法|类型|法定期限|转移时间|权利人是|请求权|优先购买权|"
        r"责任承担|表述中"
    )
    return not re.search(choice_cues, stem)


def parse_questions(doc):
    path = Path(doc["path"])
    lines = extract_docx_lines(path)
    starts = find_question_starts(lines)
    questions = []

    for position, item in enumerate(starts):
        start = item["start"]
        end = starts[position + 1]["start"] if position + 1 < len(starts) else len(lines)
        answer_index = None
        raw_answer = ""
        for index in range(start + 1, end):
            answer_match = ANSWER_RE.match(lines[index])
            if answer_match:
                answer_index = index
                raw_answer = answer_match.group(1).strip()
                break
        if answer_index is None:
            continue

        before_answer = [line.strip() for line in lines[start + 1 : answer_index] if line.strip()]
        stem_parts = [item["first"]] if item["first"] else []
        options = []
        marked_options = []
        first_option_index = None

        for index, line in enumerate(before_answer):
            option_match = OPTION_RE.match(line)
            if option_match:
                if first_option_index is None:
                    first_option_index = index
                marked_options.append(
                    {
                        "id": option_match.group(1).upper(),
                        "text": option_match.group(2).strip(),
                    }
                )

        if marked_options:
            if not item["first"]:
                stem_parts.extend(before_answer[: first_option_index or 0])
            options = marked_options
        elif item["type"] in {"single", "multiple"}:
            if item["first"]:
                if len(before_answer) >= 2:
                    options = [
                        {"id": chr(65 + index), "text": line}
                        for index, line in enumerate(before_answer)
                    ]
                else:
                    stem_parts.extend(before_answer)
            elif before_answer:
                stem_parts.append(before_answer[0])
                rest = before_answer[1:]
                if len(rest) >= 2:
                    options = [
                        {"id": chr(65 + index), "text": line}
                        for index, line in enumerate(rest)
                    ]
                else:
                    stem_parts.extend(rest)
        else:
            stem_parts.extend(before_answer)

        explanation_lines = []
        knowledge = []
        essay_answers = []
        pending_essay_prompt = ""

        for line in lines[answer_index + 1 : end]:
            if SECTION_LINE_RE.match(line):
                continue
            knowledge_match = KNOWLEDGE_RE.match(line)
            if knowledge_match:
                knowledge.append(knowledge_match.group(1).strip())
                continue
            answer_match = ANSWER_RE.match(line)
            if answer_match:
                answer_text = answer_match.group(1).strip()
                if answer_text:
                    if pending_essay_prompt:
                        essay_answers.append(f"{pending_essay_prompt}\n{answer_text}")
                        pending_essay_prompt = ""
                    else:
                        essay_answers.append(answer_text)
                continue
            explanation_match = EXPLANATION_RE.match(line)
            if explanation_match:
                if explanation_match.group(1).strip():
                    explanation_lines.append(explanation_match.group(1).strip())
                continue
            if line.startswith("【") and "】" in line:
                continue
            if item["type"] == "essay" and re.match(r"^\d+-\d+[.．、]", line.strip()):
                pending_essay_prompt = line.strip()
            elif line.strip():
                explanation_lines.append(line.strip())

        stem = "\n".join(stem_parts).strip()
        question_type = item["type"]
        fill_method = "original"

        if looks_like_judge(stem, raw_answer, question_type, options):
            judge_answer = parse_answer(raw_answer, "judge")
            if judge_answer:
                question_type = "judge"
                options = [
                    {"id": "正确", "text": "正确"},
                    {"id": "错误", "text": "错误"},
                ]
                answer = judge_answer
                if item["type"] != "judge":
                    fill_method = "judge-normalized"
            else:
                question_type = "essay"
                options = []
                answer = [raw_answer] if raw_answer else []
                fill_method = "essay-normalized"
        elif question_type == "judge":
            judge_answer = parse_answer(raw_answer, "judge")
            if judge_answer:
                options = [
                    {"id": "正确", "text": "正确"},
                    {"id": "错误", "text": "错误"},
                ]
                answer = judge_answer
            else:
                question_type = "essay"
                options = []
                answer = [raw_answer] if raw_answer else []
                fill_method = "essay-normalized"
        elif question_type == "essay":
            answer_parts = []
            if raw_answer:
                answer_parts.append(raw_answer)
            answer_parts.extend(essay_answers)
            answer = ["\n\n".join(answer_parts).strip()] if answer_parts else []
        else:
            answer = parse_answer(raw_answer, question_type)
            if question_type == "single" and len(answer) > 1:
                question_type = "multiple"

        question = {
            "doc": path.name,
            "bankId": doc["bank_id"],
            "type": question_type,
            "category": "；".join(knowledge).strip() or "未分类",
            "stem": stem,
            "options": options,
            "answer": answer,
            "explanation": "\n".join(explanation_lines).strip(),
            "note": "",
            "source": "manual",
            "sourceLine": start + 1,
            "number": item["number"],
            "fillMethod": fill_method,
        }
        questions.append(question)

    complete_missing_options(questions)
    return questions


def complete_missing_options(questions):
    complete = [
        question
        for question in questions
        if question["type"] in {"single", "multiple"} and len(question["options"]) >= 2
    ]

    for question in questions:
        if question["type"] not in {"single", "multiple"} or len(question["options"]) >= 2:
            continue

        duplicate = find_duplicate_with_options(question, complete)
        if duplicate:
            question["options"] = [dict(option) for option in duplicate["options"]]
            question["fillMethod"] = "duplicate-copy"
            question["note"] = (
                f"原 Word 缺少选项；已从同文档第 {duplicate['number']} 题复制完整选项。"
            )
            complete.append(question)
            continue

        manual = MANUAL_COMPLETED_OPTIONS.get(question["sourceLine"])
        if manual:
            question["stem"] = manual.get("stem", question["stem"])
            question["options"] = [
                {"id": option_id, "text": text} for option_id, text in manual["options"]
            ]
            question["fillMethod"] = manual["method"]
            method_label = "源截图 OCR 并人工清理" if manual["method"] == "ocr" else "题干、答案和解析"
            question["note"] = f"原 Word 缺少选项；已根据{method_label}补全。"
            complete.append(question)


def find_duplicate_with_options(question, complete):
    target = normalize_text(question["stem"])
    best = None
    for candidate in complete:
        if candidate["type"] not in {"single", "multiple"}:
            continue
        if candidate["type"] != question["type"]:
            continue
        score = difflib.SequenceMatcher(None, target, normalize_text(candidate["stem"])).ratio()
        if score >= 0.92 and (best is None or score > best[0]):
            best = (score, candidate)
    return best[1] if best else None


def validate_questions(questions):
    errors = []
    for question in questions:
        if not question["stem"]:
            errors.append((question["sourceLine"], "题干为空"))
        if question["type"] in {"single", "multiple", "judge"}:
            option_ids = {option["id"] for option in question["options"]}
            if len(option_ids) < 2:
                errors.append((question["sourceLine"], "客观题选项不足"))
            for answer in question["answer"]:
                if answer not in option_ids:
                    errors.append((question["sourceLine"], f"答案 {answer} 不在选项中"))
            if question["type"] == "single" and len(question["answer"]) != 1:
                errors.append((question["sourceLine"], "单选题答案数量不为 1"))
        if question["type"] == "essay" and not question["answer"]:
            question["answer"] = ["见原题解析。"]
    return errors


def dedupe_questions(questions):
    kept = []
    skipped = []

    for question in questions:
        bank_kept = [item for item in kept if item["bankId"] == question["bankId"]]
        duplicate = find_duplicate_question(question, bank_kept)
        if duplicate:
            skipped.append(
                {
                    "bank_id": question["bankId"],
                    "line": question["sourceLine"],
                    "number": question["number"],
                    "type": question["type"],
                    "method": question["fillMethod"],
                    "answer": question["answer"],
                    "stem": question["stem"][:160],
                    "duplicate_line": duplicate["question"]["sourceLine"],
                    "duplicate_number": duplicate["question"]["number"],
                    "duplicate_stem": duplicate["question"]["stem"][:160],
                    "similarity": round(duplicate["similarity"], 4),
                }
            )
            continue

        question["fingerprint"] = comparison_text(question)
        kept.append(question)

    return kept, skipped


def generate_sql(docs, questions):
    lines = [
        "-- Completed wrong-question banks generated from DOCX files.",
        "-- Apply to Cloudflare D1 with:",
        "-- npx wrangler d1 execute error-bank-prod --remote --file db/updates/20260730_completed_wrong_question_banks.sql",
        "",
        """CREATE TABLE IF NOT EXISTS banks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);""",
        "",
        """CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  bank_id TEXT NOT NULL,
  type TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  stem TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  answer_json TEXT NOT NULL DEFAULT '[]',
  explanation TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  ai_explanation TEXT NOT NULL DEFAULT '',
  ai_evidence TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (bank_id) REFERENCES banks(id) ON DELETE CASCADE
);""",
        "",
        "CREATE INDEX IF NOT EXISTS questions_bank_idx ON questions (bank_id);",
        "CREATE INDEX IF NOT EXISTS questions_type_idx ON questions (bank_id, type);",
        "CREATE INDEX IF NOT EXISTS questions_category_idx ON questions (bank_id, category);",
        "CREATE INDEX IF NOT EXISTS questions_fingerprint_idx ON questions (bank_id, fingerprint);",
        "",
    ]

    bank_ids = []
    for doc in docs:
        bank_ids.append(doc["bank_id"])
        lines.append(
            "INSERT INTO banks (id, name) VALUES "
            f"({sql_string(doc['bank_id'])}, {sql_string(doc['bank_name'])}) "
            "ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = CURRENT_TIMESTAMP;"
        )

    lines.append("")
    lines.append(
        "DELETE FROM questions WHERE bank_id IN ("
        + ", ".join(sql_string(bank_id) for bank_id in bank_ids)
        + ");"
    )
    lines.append("")

    for ordinal, question in enumerate(questions, start=1):
        question_id = source_uuid(question["bankId"], question["doc"], question["sourceLine"], ordinal)
        fingerprint = question.get("fingerprint") or comparison_text(question)
        values = [
            sql_string(question_id),
            sql_string(question["bankId"]),
            sql_string(question["type"]),
            sql_string(question["category"]),
            sql_string(question["stem"]),
            sql_string(json_string(question["options"])),
            sql_string(json_string(question["answer"])),
            sql_string(question["explanation"]),
            sql_string(question["note"]),
            sql_string(question["source"]),
            sql_string(fingerprint),
        ]
        lines.append(
            "INSERT INTO questions (id, bank_id, type, category, stem, options_json, "
            "answer_json, explanation, note, source, fingerprint) VALUES ("
            + ", ".join(values)
            + ");"
        )

    lines.append("")
    lines.append(
        "UPDATE banks SET updated_at = CURRENT_TIMESTAMP WHERE id IN ("
        + ", ".join(sql_string(bank_id) for bank_id in bank_ids)
        + ");"
    )
    lines.append("")
    return "\n".join(lines)


def build_audit(docs, questions, skipped_duplicates):
    by_bank = {}
    for doc in docs:
        bank_questions = [question for question in questions if question["bankId"] == doc["bank_id"]]
        bank_skipped = [
            item for item in skipped_duplicates if item["bank_id"] == doc["bank_id"]
        ]
        by_bank[doc["bank_name"]] = {
            "total": len(bank_questions),
            "types": dict(Counter(question["type"] for question in bank_questions)),
            "fill_methods": dict(Counter(question["fillMethod"] for question in bank_questions)),
            "skipped_duplicates": len(bank_skipped),
            "skipped_duplicate_lines": bank_skipped,
            "completed_lines": [
                {
                    "line": question["sourceLine"],
                    "type": question["type"],
                    "number": question["number"],
                    "method": question["fillMethod"],
                    "answer": question["answer"],
                    "stem": question["stem"][:120],
                }
                for question in bank_questions
                if question["fillMethod"] != "original"
            ],
        }
    return by_bank


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--out",
        default="db/updates/20260730_completed_wrong_question_banks.sql",
        help="SQL output path",
    )
    parser.add_argument(
        "--audit-out",
        default="db/updates/20260730_completed_wrong_question_banks.audit.json",
        help="Audit JSON output path",
    )
    args = parser.parse_args()

    docs = DEFAULT_DOCS
    questions = []
    for doc in docs:
        questions.extend(parse_questions(doc))

    errors = validate_questions(questions)
    if errors:
        for line, message in errors:
            print(f"validation error line {line}: {message}")
        raise SystemExit(1)

    original_count = len(questions)
    questions, skipped_duplicates = dedupe_questions(questions)

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(generate_sql(docs, questions), encoding="utf-8")

    audit_path = Path(args.audit_out)
    audit_path.parent.mkdir(parents=True, exist_ok=True)
    audit_path.write_text(
        json.dumps(build_audit(docs, questions, skipped_duplicates), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    print(f"Wrote {out_path}")
    print(f"Wrote {audit_path}")
    print(f"Parsed questions: {original_count}")
    print(f"Inserted questions after dedupe: {len(questions)}")
    print(f"Skipped duplicates: {len(skipped_duplicates)}")
    print("Type counts:", dict(Counter(question["type"] for question in questions)))
    print("Fill counts:", dict(Counter(question["fillMethod"] for question in questions)))


if __name__ == "__main__":
    main()
