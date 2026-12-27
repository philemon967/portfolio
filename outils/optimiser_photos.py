#!/usr/bin/env python3
"""Crée les versions légères des photos du site.

Pour chaque photo de images/photos, images/films et pour les fonds d'écran :
  - des copies WebP de plusieurs largeurs dans images/web/ ;
  - une fiche dans data/photos.json (dimensions, tailles, mini-aperçu flou).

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

WIDTHS = (480, 1080, 2400)
QUALITY = {480: 72, 1080: 78, 2400: 80}
BACKGROUND_QUALITY = 95  # dégradés sombres : évite les bandes visibles, reste très léger
PREVIEW_SIZE = 24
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


def variant(source, width):
    relative = source.relative_to(IMAGES)
    return WEB / relative.parent / f"{relative.name}-{width}.webp"


def fingerprint(path):
    # Les réglages comptent aussi : les changer régénère toutes les versions.
    digest = hashlib.sha1(repr((WIDTHS, QUALITY, BACKGROUND_QUALITY, PREVIEW_SIZE)).encode())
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


def process(source, version):
    with Image.open(source) as original:
        profile = original.info.get("icc_profile")
        # Dimensions d'origine, dans le sens où la photo s'affiche.
        width, height = original.size
        if original.getexif().get(0x0112, 1) in (5, 6, 7, 8):
            width, height = height, width
        # Lecture JPEG accélérée, en restant au-dessus de la plus grande largeur.
        original.draft(None, (max(WIDTHS), max(WIDTHS)))
        image = ImageOps.exif_transpose(original)

    # Le profil couleur est conservé (ex. Adobe RGB, Display P3) pour garder les
    # couleurs exactes ; seuls les modes que WebP ne gère pas sont convertis.
    if image.mode != "RGB":
        image, profile = to_srgb(image, profile), None

    files = {}
    for target in sorted({min(w, width) for w in WIDTHS}):
        resized = image.resize((target, max(1, round(height * target / width))), Image.LANCZOS)
        out = variant(source, target)
        out.parent.mkdir(parents=True, exist_ok=True)
        quality = next((QUALITY[w] for w in WIDTHS if w >= target), QUALITY[max(WIDTHS)])
        if source.parent.name == "textures":
            quality = BACKGROUND_QUALITY
        resized.save(out, "WEBP", quality=quality, method=4, icc_profile=profile)
        files[str(target)] = out.stat().st_size

    small = to_srgb(image, profile)
    small.thumbnail((PREVIEW_SIZE, PREVIEW_SIZE), Image.LANCZOS)
    buffer = io.BytesIO()
    small.save(buffer, "WEBP", quality=40, method=6)
    preview = "data:image/webp;base64," + base64.b64encode(buffer.getvalue()).decode()

    return {"v": version, "w": width, "h": height, "files": files, "preview": preview}


def is_current(source, entry, version):
    return (entry and entry["v"] == version
            and all(variant(source, w).is_file() for w in entry["files"]))


def main():
    known = json.loads(MANIFEST.read_text("utf-8")) if MANIFEST.is_file() else {}
    result, todo, errors = {}, [], []

    for source in sources():
        version = fingerprint(source)
        entry = known.get(key_of(source))
        if is_current(source, entry, version):
            result[key_of(source)] = entry
        else:
            todo.append((source, version))

    with ProcessPoolExecutor() as pool:
        jobs = [(source, pool.submit(process, source, version)) for source, version in todo]
        for source, job in jobs:
            try:
                result[key_of(source)] = job.result()
                print("ok     ", key_of(source))
            except Exception as error:  # une photo illisible ne bloque pas les autres
                errors.append(key_of(source))
                print("ERREUR ", key_of(source), "-", error, file=sys.stderr)

    # Retire les versions légères des photos supprimées ou remplacées.
    wanted = {variant(ROOT / key, w) for key, entry in result.items() for w in entry["files"]}
    for old in WEB.rglob("*.webp"):
        if old not in wanted:
            old.unlink()

    lines = [f"{json.dumps(k, ensure_ascii=False)}: {json.dumps(result[k], separators=(',', ':'))}"
             for k in sorted(result)]
    MANIFEST.write_text("{\n" + ",\n".join(lines) + "\n}\n", "utf-8")
    print(f"{len(todo) - len(errors)} photo(s) traitée(s), {len(result)} au total, {len(errors)} erreur(s).")
    return 0  # sans fiche, le site affiche simplement la photo d'origine


if __name__ == "__main__":
    sys.exit(main())
