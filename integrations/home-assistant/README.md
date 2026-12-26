# DeviceSDK for Home Assistant

Shows the devices of a self-hosted [DeviceSDK](https://devicesdk.com) server as Home Assistant entities: sensors, binary sensors, switches, lights and numbers.

Setup and use: <https://docs.devicesdk.com/guides/home-assistant/>

## Development

Needs Python 3.14.

```bash
python3.14 -m venv .venv && . .venv/bin/activate
pip install -r requirements_test.txt
ruff check . && ruff format --check .
pytest
```

Check the metadata with Home Assistant's own validator:

```bash
docker run --rm -v "$PWD":/github/workspace:ro ghcr.io/home-assistant/hassfest
```

`requirements_test.txt` pins one Home Assistant release. Update the three versions together.

## Distribution

HACS needs `custom_components/` at the root of a repository, so it can't install from this monorepo. A mirror repository with the contents of this directory is still to be created.

## License

AGPL-3.0-only
