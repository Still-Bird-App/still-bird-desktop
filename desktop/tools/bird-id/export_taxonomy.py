# /// script
# requires-python = ">=3.10"
# ///
"""Write the order and family of every species Still can name, for browsing by taxonomy.

Reads the bundled region catalogs and the downloadable packs, which already
give each species its eBird family, and writes, to the Electron app (committed):

    birdTaxonomy.json    orders, their families, the families' genera, and
                         each genus' species codes, all in taxonomic order,
                         with Chinese names for the orders, families and
                         the genera `genus_names.zh.tsv` names

The catalogs don't carry the order, so the families are listed below under
their eBird (Clements) order, in eBird's sequence. Chinese names follow
郑光美《中国鸟类分类与分布名录》 where it covers the family; the rest take
the name most Chinese references use, matching the species' own Chinese names.

No published list names every genus in Chinese, so `genus_names.zh.tsv` is
built from three sources, in this order, and its `source` column says which:

    family      the only genus of its family takes the family's name
                (Upupidae 戴胜科 -> Upupa 戴胜属)
    wikidata    the genus' Chinese label on Wikidata (CC0), in simplified
                characters, ending in 属, and kept only when its last
                character before 属 appears in one of its species' Chinese
                names; labels two genera share are dropped
    monotypic   a genus with one species in the world (AviList v2026) takes
                that species' Chinese name (Clangula 长尾鸭 -> 长尾鸭属)

`wikidata-fixed` marks the few labels corrected by hand to match their family
and species. A genus missing from the file keeps its Latin name.

Species keep the sequence of the catalogs that list them taxonomically
(Southeast Asia, Sichuan, Singapore, Malaysia). A species only the China pack
lists follows the last species of its genus. When eBird's taxonomy is cached
in `cache/ebird_taxonomy.csv` (downloaded by the other exporters), it checks
every family's order and gives the exact species sequence instead.

    uv run export_taxonomy.py
"""

import csv
import json
import re
from pathlib import Path

HERE = Path(__file__).parent
ROOT = HERE.parents[2]
CACHE = HERE / "cache"
BUNDLED = ROOT / "desktop" / "Resources" / "BirdID"
PACKS = ROOT / "desktop" / "region-packs"
OUTPUT = ROOT / "desktop" / "apps" / "electron" / "src" / "shared" / "birdTaxonomy.json"
GENUS_NAMES = HERE / "genus_names.zh.tsv"
# Catalogs in taxonomic order, the most complete first.
ORDERED = [
    PACKS.glob("southeast-asia-*/southeast-asia.json"),
    [BUNDLED / "sichuan.json", BUNDLED / "singapore.json", BUNDLED / "malaysia.json"],
]

# Orders in eBird's sequence, each with its families in sequence:
# (order, Chinese name, [(family, Chinese name), ...]).
ORDERS = [
    ("Casuariiformes", "鹤鸵目", [("Casuariidae", "鹤鸵科")]),
    ("Anseriformes", "雁形目", [("Anseranatidae", "鹊雁科"), ("Anatidae", "鸭科")]),
    ("Galliformes", "鸡形目", [("Megapodiidae", "冢雉科"), ("Numididae", "珠鸡科"), ("Phasianidae", "雉科")]),
    ("Columbiformes", "鸽形目", [("Columbidae", "鸠鸽科")]),
    ("Pterocliformes", "沙鸡目", [("Pteroclidae", "沙鸡科")]),
    ("Otidiformes", "鸨形目", [("Otididae", "鸨科")]),
    ("Musophagiformes", "蕉鹃目", [("Musophagidae", "蕉鹃科")]),
    ("Cuculiformes", "鹃形目", [("Cuculidae", "杜鹃科")]),
    ("Caprimulgiformes", "夜鹰目", [("Caprimulgidae", "夜鹰科")]),
    ("Podargiformes", "蟆口鸱目", [("Podargidae", "蟆口鸱科")]),
    ("Aegotheliformes", "裸鼻鸱目", [("Aegothelidae", "裸鼻鸱科")]),
    ("Apodiformes", "雨燕目", [("Apodidae", "雨燕科"), ("Hemiprocnidae", "凤头雨燕科")]),
    ("Gruiformes", "鹤形目", [
        ("Sarothruridae", "侏秧鸡科"), ("Rallidae", "秧鸡科"), ("Heliornithidae", "鳍趾䴘科"), ("Gruidae", "鹤科"),
    ]),
    ("Charadriiformes", "鸻形目", [
        ("Burhinidae", "石鸻科"), ("Recurvirostridae", "反嘴鹬科"), ("Ibidorhynchidae", "鹮嘴鹬科"),
        ("Haematopodidae", "蛎鹬科"), ("Charadriidae", "鸻科"), ("Rostratulidae", "彩鹬科"),
        ("Jacanidae", "水雉科"), ("Scolopacidae", "鹬科"), ("Turnicidae", "三趾鹑科"),
        ("Dromadidae", "蟹鸻科"), ("Glareolidae", "燕鸻科"), ("Stercorariidae", "贼鸥科"),
        ("Alcidae", "海雀科"), ("Laridae", "鸥科"),
    ]),
    ("Phoenicopteriformes", "红鹳目", [("Phoenicopteridae", "红鹳科")]),
    ("Podicipediformes", "䴙䴘目", [("Podicipedidae", "䴙䴘科")]),
    ("Phaethontiformes", "鹲形目", [("Phaethontidae", "鹲科")]),
    ("Gaviiformes", "潜鸟目", [("Gaviidae", "潜鸟科")]),
    ("Procellariiformes", "鹱形目", [("Oceanitidae", "洋海燕科"), ("Hydrobatidae", "海燕科"), ("Procellariidae", "鹱科")]),
    ("Ciconiiformes", "鹳形目", [("Ciconiidae", "鹳科")]),
    ("Suliformes", "鲣鸟目", [
        ("Fregatidae", "军舰鸟科"), ("Sulidae", "鲣鸟科"), ("Anhingidae", "蛇鹈科"), ("Phalacrocoracidae", "鸬鹚科"),
    ]),
    ("Pelecaniformes", "鹈形目", [("Threskiornithidae", "鹮科"), ("Ardeidae", "鹭科"), ("Pelecanidae", "鹈鹕科")]),
    ("Accipitriformes", "鹰形目", [("Pandionidae", "鹗科"), ("Accipitridae", "鹰科")]),
    ("Strigiformes", "鸮形目", [("Tytonidae", "草鸮科"), ("Strigidae", "鸱鸮科")]),
    ("Trogoniformes", "咬鹃目", [("Trogonidae", "咬鹃科")]),
    ("Bucerotiformes", "犀鸟目", [("Upupidae", "戴胜科"), ("Phoeniculidae", "林戴胜科"), ("Bucerotidae", "犀鸟科")]),
    ("Coraciiformes", "佛法僧目", [("Meropidae", "蜂虎科"), ("Alcedinidae", "翠鸟科"), ("Coraciidae", "佛法僧科")]),
    ("Piciformes", "啄木鸟目", [("Megalaimidae", "拟啄木鸟科"), ("Indicatoridae", "响蜜䴕科"), ("Picidae", "啄木鸟科")]),
    ("Falconiformes", "隼形目", [("Falconidae", "隼科")]),
    ("Psittaciformes", "鹦鹉目", [("Cacatuidae", "凤头鹦鹉科"), ("Psittaculidae", "长尾鹦鹉科"), ("Psittacidae", "鹦鹉科")]),
    ("Passeriformes", "雀形目", [
        ("Calyptomenidae", "绿阔嘴鸟科"), ("Eurylaimidae", "阔嘴鸟科"), ("Pittidae", "八色鸫科"),
        ("Ptilonorhynchidae", "园丁鸟科"), ("Climacteridae", "短嘴旋木雀科"), ("Maluridae", "细尾鹩莺科"),
        ("Meliphagidae", "吸蜜鸟科"), ("Acanthizidae", "刺嘴莺科"), ("Pomatostomidae", "弯嘴鹛科"),
        ("Orthonychidae", "刺尾鸫科"), ("Cinclosomatidae", "鹑鸫科"), ("Campephagidae", "山椒鸟科"),
        ("Neosittidae", "澳䴓科"), ("Eulacestomatidae", "犁嘴鸟科"), ("Oreoicidae", "钟鹟科"),
        ("Paramythiidae", "冠啄果鸟科"), ("Vireonidae", "莺雀科"), ("Pachycephalidae", "啸鹟科"),
        ("Oriolidae", "黄鹂科"), ("Machaerirhynchidae", "船嘴鹟科"), ("Artamidae", "燕鵙科"),
        ("Rhagologidae", "斑啸鹟科"), ("Vangidae", "钩嘴鵙科"), ("Pityriasidae", "棘头鵙科"),
        ("Aegithinidae", "雀鹎科"), ("Rhipiduridae", "扇尾鹟科"), ("Dicruridae", "卷尾科"),
        ("Paradisaeidae", "极乐鸟科"), ("Ifritidae", "鹛鸫科"), ("Monarchidae", "王鹟科"),
        ("Melampittidae", "黑脚风鸟科"), ("Platylophidae", "冠鸦科"), ("Laniidae", "伯劳科"),
        ("Corvidae", "鸦科"), ("Cnemophilidae", "短嘴极乐鸟科"), ("Melanocharitidae", "啄果鸟科"),
        ("Petroicidae", "鸲鹟科"), ("Eupetidae", "长颈鸫科"), ("Stenostiridae", "玉鹟科"),
        ("Paridae", "山雀科"), ("Remizidae", "攀雀科"), ("Alaudidae", "百灵科"),
        ("Cisticolidae", "扇尾莺科"), ("Acrocephalidae", "苇莺科"), ("Locustellidae", "蝗莺科"),
        ("Pnoepygidae", "鳞胸鹪鹛科"), ("Hirundinidae", "燕科"), ("Pycnonotidae", "鹎科"),
        ("Phylloscopidae", "柳莺科"), ("Cettiidae", "树莺科"), ("Aegithalidae", "长尾山雀科"),
        ("Sylviidae", "林莺科"), ("Paradoxornithidae", "鸦雀科"), ("Zosteropidae", "绣眼鸟科"),
        ("Timaliidae", "林鹛科"), ("Pellorneidae", "幽鹛科"), ("Leiothrichidae", "噪鹛科"),
        ("Regulidae", "戴菊科"), ("Tichodromidae", "旋壁雀科"), ("Sittidae", "䴓科"),
        ("Certhiidae", "旋木雀科"), ("Troglodytidae", "鹪鹩科"), ("Elachuridae", "丽星鹩鹛科"),
        ("Cinclidae", "河乌科"), ("Sturnidae", "椋鸟科"), ("Mimidae", "嘲鸫科"),
        ("Turdidae", "鸫科"), ("Muscicapidae", "鹟科"), ("Bombycillidae", "太平鸟科"),
        ("Hylocitreidae", "林啸鹟科"), ("Dicaeidae", "啄花鸟科"), ("Nectariniidae", "花蜜鸟科"),
        ("Irenidae", "和平鸟科"), ("Chloropseidae", "叶鹎科"), ("Ploceidae", "织雀科"),
        ("Estrildidae", "梅花雀科"), ("Viduidae", "维达雀科"), ("Prunellidae", "岩鹨科"),
        ("Urocynchramidae", "朱鹀科"), ("Passeridae", "雀科"), ("Motacillidae", "鹡鸰科"),
        ("Fringillidae", "燕雀科"), ("Calcariidae", "铁爪鹀科"), ("Emberizidae", "鹀科"),
    ]),
]


def catalogs():
    return [*BUNDLED.glob("*.json"), *PACKS.glob("*/*.json")]


def species_sequence(species):
    """Every code, in taxonomic order."""
    taxonomy = CACHE / "ebird_taxonomy.csv"
    if taxonomy.exists():
        with open(taxonomy, newline="") as f:
            rank = {r["SPECIES_CODE"]: float(r["TAXON_ORDER"]) for r in csv.DictReader(f)}
        if missing := sorted(set(species) - set(rank)):
            raise SystemExit(f"Not in the cached eBird taxonomy: {', '.join(missing[:10])}")
        return sorted(species, key=rank.__getitem__)

    sequence = []
    for paths in ORDERED:
        for path in paths:
            if not Path(path).exists():
                continue
            rows = json.loads(Path(path).read_text())["species"]
            if not sequence:
                sequence.extend(s["code"] for s in rows)
                continue
            previous = None
            for s in rows:
                code = s["code"]
                if code not in sequence:
                    if previous is None:
                        continue  # Placed by its genus below.
                    # A species this catalog adds follows the one it follows here.
                    sequence.insert(sequence.index(previous) + 1, code)
                previous = code
    for code in species:
        if code in sequence:
            continue
        genus = species[code]["scientificName"].split()[0]
        relatives = [i for i, other in enumerate(sequence) if species[other]["scientificName"].split()[0] == genus]
        family = [i for i, other in enumerate(sequence) if species[other]["family"] == species[code]["family"]]
        place = (relatives or family or [len(sequence) - 1])[-1] + 1
        sequence.insert(place, code)
    return sequence


def check_orders():
    """Compare each family's order with eBird's, when its taxonomy is cached."""
    taxonomy = CACHE / "ebird_taxonomy.csv"
    if not taxonomy.exists():
        return
    with open(taxonomy, newline="") as f:
        ebird = {r["FAMILY_SCI_NAME"]: r["ORDER"] for r in csv.DictReader(f) if r["FAMILY_SCI_NAME"]}
    wrong = [f"{family} ({order}, eBird {ebird[family]})" for order, _, families in ORDERS
             for family, _ in families if family in ebird and ebird[family] != order]
    if wrong:
        raise SystemExit("Families under another order in eBird's taxonomy: " + "; ".join(wrong))


def genus_names():
    """Genus -> Chinese name, for the genera that have one."""
    with open(GENUS_NAMES, newline="") as f:
        return {r["genus"]: r["zh"] for r in csv.DictReader(f, delimiter="\t")}


def main():
    check_orders()
    genus_zh = genus_names()
    species = {}
    english = {}
    for path in catalogs():
        for s in json.loads(path.read_text()).get("species", []):
            species.setdefault(s["code"], s)
            english.setdefault(s["family"], s["familyName"])

    listed = {family for _, _, families in ORDERS for family, _ in families}
    if missing := sorted(set(english) - listed):
        raise SystemExit(f"Add these families to ORDERS: {', '.join(missing)}")

    # Family -> genus -> codes; a genus keeps the place of its first species.
    by_family = {}
    for code in species_sequence(species):
        genus = species[code]["scientificName"].split()[0]
        by_family.setdefault(species[code]["family"], {}).setdefault(genus, []).append(code)

    orders = []
    for order, order_zh, families in ORDERS:
        entries = [{"name": family, "english": english[family], "zh": zh,
                    "genera": [{"name": genus, **({"zh": genus_zh[genus]} if genus in genus_zh else {}), "species": codes}
                               for genus, codes in by_family[family].items()]}
                   for family, zh in families if family in by_family]
        if entries:
            orders.append({"name": order, "zh": order_zh, "families": entries})

    output = {
        "attribution": "Orders, families and their sequence: eBird/Clements taxonomy, Cornell Lab of Ornithology. "
        "Chinese names: 郑光美《中国鸟类分类与分布名录》 where it covers the family; "
        "genera: Wikidata (CC0) and AviList v2026 (CC BY 4.0), see genus_names.zh.tsv.",
        "orders": orders,
    }
    text = json.dumps(output, indent=1, ensure_ascii=False)
    # One line per genus keeps the file small and its diffs readable.
    text = re.sub(r'\{\s*"name": ("[^"]+"),(?:\s*"zh": ("[^"]+"),)?\s*"species": \[([^\]]*)\]\s*\}',
                  lambda m: '{"name": %s, %s"species": [%s]}' % (
                      m[1], f'"zh": {m[2]}, ' if m[2] else "", ", ".join(re.findall(r'"[^"]+"', m[3]))), text)
    OUTPUT.write_text(text + "\n")
    families = [f for o in orders for f in o["families"]]
    genera = sum(len(f["genera"]) for f in families)
    named = sum(1 for f in families for g in f["genera"] if "zh" in g)
    print(f"Wrote {len(species)} species in {genera} genera ({named} with Chinese names), "
          f"{len(families)} families and {len(orders)} orders to {OUTPUT}")


if __name__ == "__main__":
    main()
