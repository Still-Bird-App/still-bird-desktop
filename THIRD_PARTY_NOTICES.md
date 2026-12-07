# Third-party notices

GPL-3.0-only applies to original project code. The following components retain their upstream terms.

| Material | Source and treatment |
| --- | --- |
| Regional presence lists and country counts | Cornell Lab of Ornithology, EOD – eBird Observation Dataset. Still Bird filters 2000–2025 records, aggregates them by region, and matches scientific names to eBird taxonomy. The local Singapore, Malaysia and Sichuan catalogs and the included Southeast Asia pack retain their attributions. [Dataset and citation](https://doi.org/10.15468/aomfnb) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Species vectors | Imageomics Institute, BioCLIP 2 (MIT). Still Bird encodes species-name prompts into vectors in catalog order. The full model is a separate download. [Model card](https://huggingface.co/imageomics/bioclip-2) |
| Bird detector | RT-DETRv2 from Peking University, Apache-2.0. The model exporter converts the detector to ONNX. [Model card](https://huggingface.co/PekingU/rtdetr_v2_r50vd) |
| Simplified Chinese species names | Gill, Donsker & Rasmussen, IOC World Bird List v15.2. The name exporter matches scientific names and falls back to family and epithet. [IOC World Bird List](https://www.worldbirdnames.org/) · [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) |
| Taxonomy and genus names | Species codes, scientific names and family sequence follow Cornell's eBird/Clements taxonomy. Chinese family names follow 郑光美《中国鸟类分类与分布名录》. The genus lookup includes Wikidata labels (CC0) and names derived using AviList v2026 (CC BY 4.0). See the source column in `desktop/tools/bird-id/genus_names.zh.tsv` and the attribution in `birdTaxonomy.json`. [Cornell checklist](https://www.birds.cornell.edu/clementschecklist/) · [Wikidata](https://www.wikidata.org/) · [AviList](https://www.avilist.org/) |
| Evaluation images | The optional iNaturalist sample fetchers reference separately licensed photos. Each pinned observation links to its photographer and license in `gate-samples.json`. Downloaded photos stay outside the source distribution. |

The desktop build resolves npm dependencies from `desktop/apps/electron/package-lock.json` and Rust dependencies from `desktop/Cargo.lock`. Electron ships its own license and Chromium third-party notices. React and Electron use MIT, Lucide uses ISC, Inter uses the SIL Open Font License, and ONNX Runtime uses MIT. Preserve the license and notice files supplied by installed dependencies when redistributing a binary.
