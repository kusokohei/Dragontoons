<!-- Dragontoons README - visual first, text last -->

<p align="center">
  <img src="assets/banner.png" alt="Dragontoons - CloudStream 3 and AnymeX extension" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-6-22d3ee?style=for-the-badge&labelColor=0b1220" alt="Version 6">
  <img src="https://img.shields.io/badge/CloudStream-3-0ea5e9?style=for-the-badge&labelColor=0b1220" alt="CloudStream 3">
  <img src="https://img.shields.io/badge/AnymeX-ready-22d3ee?style=for-the-badge&labelColor=0b1220" alt="AnymeX ready">
  <img src="https://img.shields.io/badge/status-beta-f59e0b?style=for-the-badge&labelColor=0b1220" alt="Beta">
</p>

<p align="center">
  <sub><b>Movies</b> &nbsp;·&nbsp; <b>TV Shows</b> &nbsp;·&nbsp; <b>Cartoons</b> &nbsp;·&nbsp; English</sub>
</p>

<br>

<table>
<tr>
<td width="50%" valign="top" align="center">
  <img src="assets/icon.png" width="96" alt="Dragontoons icon">
  <h2>CloudStream 3</h2>
  <p><code>Settings</code> → <code>Extensions</code> → <code>Add repository</code></p>
  <p>👉 Install <b>Dragontoons</b>, then open any show or movie.</p>
</td>
<td width="50%" valign="top" align="center">
  <img src="assets/icon.png" width="96" alt="Dragontoons icon">
  <h2>AnymeX</h2>
  <p><code>Extensions</code> → <code>CloudStream</code> → <code>Add repository</code></p>
  <p>👉 Install <b>Dragontoons</b> and open it. Home starts on <b>Popular</b>.</p>
  <p><sub>Icon still old after an update? Remove and reinstall Dragontoons.</sub></p>
</td>
</tr>
</table>

<p align="center"><b>One URL installs it</b></p>

```url
https://raw.githubusercontent.com/Kusokohei/Toonix/main/repo.json
```

<br>

<p align="center">
  <img src="assets/preview.svg" alt="Preview of Dragontoons inside a mobile streaming app" width="100%">
</p>

<br>

<p align="center">
  <img src="assets/features.svg" alt="Dragontoons feature overview" width="100%">
</p>

<br>

<table>
<tr>
<td align="center"><b>Version</b><br><sub>6</sub></td>
<td align="center"><b>Status</b><br><sub>Beta</sub></td>
<td align="center"><b>Types</b><br><sub>Movie · TV Series · Cartoon</sub></td>
<td align="center"><b>Language</b><br><sub>English</sub></td>
<td align="center"><b>Package</b><br><sub><code>com.dragontoons</code></sub></td>
<td align="center"><b>Site</b><br><sub><a href="https://toonix.bond">toonix.bond</a></sub></td>
</tr>
</table>

<br>

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/Kusokohei/Toonix/main/repo.json"><b>Repository URL</b><br><code>repo.json</code></a></td>
<td align="center"><a href="https://raw.githubusercontent.com/Kusokohei/Toonix/builds/plugins.json"><b>Plugin list</b><br><code>plugins.json</code></a></td>
<td align="center"><a href="https://raw.githubusercontent.com/Kusokohei/Toonix/builds/Dragontoons.cs3"><b>Latest build</b><br><code>Dragontoons.cs3</code></a></td>
<td align="center"><a href="https://github.com/Kusokohei/Toonix"><b>Source</b><br><code>Kusokohei/Toonix</code></a></td>
</tr>
</table>

<details>
<summary><b>Build &amp; project details</b></summary>

<br>

Every push to `main` runs **Build Dragontoons Extension** in GitHub Actions:

1. `./gradlew make makePluginsJson` builds `Dragontoons.cs3` and `plugins.json`.
2. **github-actions[bot]** publishes them, with `repo.json`, to the `builds` branch.
3. The same files are uploaded as the `dragontoons-cs3-and-plugins-json` workflow artifact.

The workflow uses the built-in `GITHUB_TOKEN` with `permissions: contents: write`; no personal token is required. If `builds` is protected, allow GitHub Actions to push to it.

| Folder | Contents |
| --- | --- |
| `Dragontoons/` | Extension module (`com.dragontoons`): provider, player, link processing, metadata, settings, plugin entry |
| `assets/` | Icon, banner, logo, README preview graphics |
| `repo.json` | CloudStream repository manifest |
| `.github/workflows/build.yml` | Automatic build and publish workflow |

</details>

<p align="center">
  <sub>Dragontoons for CloudStream 3 / AnymeX · <a href="https://toonix.bond">toonix.bond</a></sub>
</p>
