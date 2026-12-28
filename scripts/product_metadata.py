#!/usr/bin/env python3
"""Read build/release metadata from the repository's root product.json."""
import argparse
import json
from pathlib import Path

from desktop.desktop_bundle import load_product


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--field", choices=("id", "display_name", "version", "license"))
    args = parser.parse_args()
    metadata = load_product(Path(__file__).resolve().parents[1])
    print(metadata[args.field] if args.field else json.dumps(metadata, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
