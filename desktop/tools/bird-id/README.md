# Bird ID and region packs

Run these commands from this directory. The exporters use uv script environments. The first model export downloads BioCLIP 2 weights. Allow several gigabytes of disk space.

~~~sh
uv run export_region.py SG MY CN-51
uv run export_se_asia.py
python3 export_taxonomy.py
uv run export_names.py zh-Hans
python3 test_ranking.py
~~~

The first command writes Singapore, Malaysia and Sichuan catalog/vector pairs to `desktop/Resources/BirdID/`. It filters GBIF EOD to CC BY 4.0 records from 2000–2025 and requires two records per scientific name. Each vector row is a little-endian float32 BioCLIP embedding in catalog order. The metadata includes the vector width, logit scale, attribution and a version derived from metadata and vector bytes.

The Southeast Asia pack shares embeddings across eleven countries and stores separate country counts. Its exporter writes files under `desktop/region-packs/<version>/` and updates the Electron manifest with sizes and SHA-256 hashes. Serve those files under the base URL set by `STILL_REGION_PACK_URL` when testing an updated pack. The China pilot exporter (`python3 export_china.py`) requires the three local catalogs above and resolves GBIF species keys on the first run. Old GBIF responses in `cache/` can be moved aside for a fresh snapshot.

Use `uv run export_onnx.py` to export the detector and encoder. The optional standalone prototype and comparison scripts have their own dependencies and inputs. Prototype downloads from eBird and iNaturalist stay in the local cache or sample folder. Check each source's terms before redistributing downloaded material.
