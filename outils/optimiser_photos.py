#!/usr/bin/env python3
"""Crée les versions légères des photos du site.

Pour chaque photo de images/photos, images/films et pour les fonds d'écran :
  - une version rapide (WebP, 480 px) et des versions haute qualité (JPEG à
    peine compressé, 800 et 1200 px, plus 2000 px en paysage) dans images/web/ ;
  - une fiche dans data/photos.json (dimensions, tailles, mini-aperçu flou).
En plein écran sur un grand écran, le site affiche la photo d'origine.
Deux photos identiques (une couverture et la même image dans le projet)
partagent leurs versions haute qualité.

Les photos d'origine ne sont jamais modifiées. Seules les photos nouvelles ou
remplacées sont traitées. GitHub lance ce script tout seul à chaque ajout de
photo (.github/workflows/photos.yml).

À la main :  pip install Pillow  puis  python3 outils/optimiser_photos.py
"""
import base64
import hashlib
import io
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from PIL import Image, ImageCms, ImageOps

ROOT = Path(__file__).resolve().parent.parent
IMAGES = ROOT / "images"
WEB = IMAGES / "web"
MANIFEST = ROOT / "data" / "photos.json"

FAST_WIDTH = 480
FAST_QUALITY = 55
HQ_WIDTHS = (800, 1200)
LANDSCAPE_WIDTHS = (800, 1200, 2000)  # recadrées ou en largeur : besoin de plus
HQ_QUALITY = 95                # JPEG 4:4:4 : perte invisible à l'œil
BACKGROUND_WIDTHS = (1200, 2400)
PREVIEW_SIZE = 24
SETTINGS = (FAST_WIDTH, FAST_QUALITY, HQ_WIDTHS, LANDSCAPE_WIDTHS, HQ_QUALITY, BACKGROUND_WIDTHS, PREVIEW_SIZE, "v2")
EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
BACKGROUNDS = ("textures/home-landscape.jpg", "textures/home-portrait.jpg")


def sources():
    found = [IMAGES / name for name in BACKGROUNDS if (IMAGES / name).is_file()]
    for folder in ("photos", "films"):
        found += [
            p for p in (IMAGES / folder).rglob("*")
            if p.is_file() and p.suffix.lower() in EXTENSIONS and not p.name.startswith(".")
        ]
    return sorted(found)


def key_of(path):
    return path.relative_to(ROOT).as_posix()


def is_background(source):
    return source.parent.name == "textures"


def variant(source, suffix):
    relative = source.relative_to(IMAGES)
    return WEB / relative.parent / f"{relative.name}-{suffix}"


def fast_file(source):
    return variant(source, f"{FAST_WIDTH}.webp")


def hq_file(source, width):
    return variant(source, f"{width}.jpg")


def fingerprint(path):
    # Les réglages comptent aussi : les changer régénère toutes les versions.
    digest = hashlib.sha1(repr(SETTINGS).encode())
    digest.update(path.read_bytes())
    return digest.hexdigest()[:10]


def to_srgb(image, profile):
    if profile:
        try:
            return ImageCms.profileToProfile(
                image, ImageCms.ImageCmsProfile(io.BytesIO(profile)),
                ImageCms.createProfile("sRGB"), outputMode="RGB")
        except ImageCms.PyCMSError:
            pass
    return image.convert("RGB")


def process(source, version, with_hq):
    with Image.open(source) as original:
        profile = original.info.get("icc_profile")
        # Dimensions d'origine, dans le sens où la photo s'affiche.
        width, height = original.size
        if original.getexif().get(0x0112, 1) in (5, 6, 7, 8):
            width, height = height, width
        # Lecture JPEG accélérée, en restant au-dessus de la plus grande largeur.
        original.draft(None, (max(BACKGROUND_WIDTHS),) * 2)
        image = ImageOps.exif_transpose(original)

    # Le profil couleur est conservé (ex. Adobe RGB, Display P3) pour garder les
    # couleurs exactes ; seuls les modes que WebP ne gère pas sont convertis.
    if image.mode != "RGB":
        image, profile = to_srgb(image, profile), None

    def resized(target):
        return image.resize((target, max(1, round(height * target / width))), Image.LANCZOS)

    fast = fast_file(source)
    fast.parent.mkdir(parents=True, exist_ok=True)
    fast_width = min(FAST_WIDTH, width)
    resized(fast_width).save(fast, "WEBP", quality=95 if is_background(source) else FAST_QUALITY,
                             method=6, icc_profile=profile)

    files = {}
    if with_hq:
        widths = (BACKGROUND_WIDTHS if is_background(source)
                  else LANDSCAPE_WIDTHS if width >= height else HQ_WIDTHS)
        for target in sorted({min(w, width) for w in widths}):
            out = hq_file(source, target)
            resized(target).save(out, "JPEG", quality=HQ_QUALITY, subsampling=0,
                                 optimize=True, progressive=True, icc_profile=profile)
            files[str(target)] = out.stat().st_size

    small = to_srgb(image, profile)
    small.thumbnail((PREVIEW_SIZE, PREVIEW_SIZE), Image.LANCZOS)
    buffer = io.BytesIO()
    small.save(buffer, "WEBP", quality=40, method=6)
    preview = "data:image/webp;base64," + base64.b64encode(buffer.getvalue()).decode()

    return {"v": version, "w": width, "h": height, "size": source.stat().st_size,
            "fast": [fast_width, fast.stat().st_size], "files": files, "preview": preview}


def is_current(source, entry, version, same_as):
    return (entry and entry["v"] == version and entry.get("sameAs") == same_as
            and fast_file(source).is_file()
            and all(hq_file(source, w).is_file() for w in ({} if same_as else entry["files"])))


def main():
    known = json.loads(MANIFEST.read_text("utf-8")) if MANIFEST.is_file() else {}
    result, todo, errors = {}, [], []

    # La première photo d'un contenu donné porte la haute qualité ; les suivantes
    # y renvoient avec "sameAs".
    first = {}
    for source in sources():
        version = fingerprint(source)
        leader = first.setdefault(version, source)
        same_as = None if leader == source else key_of(leader)
        entry = known.get(key_of(source))
        if is_current(source, entry, version, same_as):
            result[key_of(source)] = entry
        else:
            todo.append((source, version, same_as))

    with ProcessPoolExecutor() as pool:
        jobs = [(source, same_as, pool.submit(process, source, version, same_as is None))
                for source, version, same_as in todo]
        for source, same_as, job in jobs:
            try:
                entry = job.result()
                if same_as:
                    entry["sameAs"] = same_as
                result[key_of(source)] = entry
                print("ok     ", key_of(source))
            except Exception as error:  # une photo illisible ne bloque pas les autres
                errors.append(key_of(source))
                print("ERREUR ", key_of(source), "-", error, file=sys.stderr)

    # Retire les versions légères des photos supprimées ou remplacées.
    wanted = {fast_file(ROOT / key) for key in result}
    wanted |= {hq_file(ROOT / key, w) for key, entry in result.items() for w in entry["files"]}
    for old in WEB.rglob("*"):
        if old.is_file() and old not in wanted:
            old.unlink()

    lines = [f"{json.dumps(k, ensure_ascii=False)}: {json.dumps(result[k], separators=(',', ':'))}"
             for k in sorted(result)]
    MANIFEST.write_text("{\n" + ",\n".join(lines) + "\n}\n", "utf-8")
    print(f"{len(todo) - len(errors)} photo(s) traitée(s), {len(result)} au total, {len(errors)} erreur(s).")
    return 0  # sans fiche, le site affiche simplement la photo d'origine


if __name__ == "__main__":
    sys.exit(main())
