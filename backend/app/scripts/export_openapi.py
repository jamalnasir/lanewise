"""Write the OpenAPI contract: python -m app.scripts.export_openapi <path>"""

import json
import sys
from pathlib import Path

from app.entrypoints.api import create_app


def main() -> None:
    target = Path(sys.argv[1] if len(sys.argv) > 1 else "../contracts/openapi/openapi.json")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(create_app().openapi(), indent=2) + "\n", encoding="utf-8")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()
