<p align="center">
  <img src="assets/banner.png" alt="Toonix - CloudStream 3 and AnymeX extension" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-5-22d3ee?style=for-the-badge&labelColor=0b1220" alt="Version 5">
  <img src="https://img.shields.io/badge/CloudStream-3-0ea5e9?style=for-the-badge&labelColor=0b1220" alt="CloudStream 3">
  <img src="https://img.shields.io/badge/AnymeX-ready-22d3ee?style=for-the-badge&labelColor=0b1220" alt="AnymeX ready">
  <img src="https://img.shields.io/badge/status-beta-f59e0b?style=for-the-badge&labelColor=0b1220" alt="Beta">
</p>

<p align="center">
  <b>Stream <code>toonix.bond</code> inside CloudStream 3 and AnymeX.</b><br>
  <sub>Movies &nbsp;·&nbsp; TV Shows &nbsp;·&nbsp; Cartoons &nbsp;·&nbsp; English</sub>
</p>

<p align="center">
  <img src="assets/preview.svg" alt="Preview of Toonix inside a mobile streaming app" width="100%">
</p>

## Install

<table>
<tr>
<td width="50%" valign="top" align="center">
  <img src="assets/icon.png" width="76" alt="Toonix icon">
  <h3>CloudStream 3</h3>
  <p><code>Settings</code> → <code>Extensions</code> → <code>Add repository</code></p>
  <p>Install <b>Toonix</b>, then open any show or movie.</p>
</td>
<td width="50%" valign="top" align="center">
  <img src="assets/icon.png" width="76" alt="Toonix icon">
  <h3>AnymeX</h3>
  <p><code>Extensions</code> → <code>CloudStream</code> → <code>Add repository</code></p>
  <p>Install <b>Toonix</b> and open it. Home starts on <b>Popular</b>.</p>
  <p><sub>Icon still old after an update? Remove and reinstall Toonix.</sub></p>
</td>
</tr>
</table>

<p align="center"><b>Add this repository URL</b></p>

```url
https://raw.githubusercontent.com/Kusokohei/Toonix/main/repo.json
```

## What you get

<p align="center">
  <img src="assets/features.svg" alt="Toonix feature overview" width="100%">
</p>

<table>
<tr>
<td align="center"><b>Version</b><br>5</td>
<td align="center"><b>Status</b><br>Beta</td>
<td align="center"><b>Types</b><br>Movie · TV Series · Cartoon</td>
<td align="center"><b>Language</b><br>English</td>
<td align="center"><b>Package</b><br><code>com.toonix</code></td>
</tr>
</table>

## Links

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/Kusokohei/Toonix/main/repo.json"><b>Repository URL</b><br><code>repo.json</code></a></td>
<td align="center"><a href="https://raw.githubusercontent.com/Kusokohei/Toonix/builds/plugins.json"><b>Plugin list</b><br><code>plugins.json</code></a></td>
<td align="center"><a href="https://raw.githubusercontent.com/Kusokohei/Toonix/builds/Toonix.cs3"><b>Latest build</b><br><code>Toonix.cs3</code></a></td>
<td align="center"><a href="https://github.com/Kusokohei/Toonix"><b>Source</b><br><code>kusokohei/Toonix</code></a></td>
</tr>
</table>

<details>
<summary><b>Build &amp; project details</b></summary>

<br>

Every push to `main` runs **Build Toonix Extension** in GitHub Actions:

1. `./gradlew make makePluginsJson` builds `Toonix.cs3` and `plugins.json`.
2. **github-actions[bot]** publishes them, with `repo.json`, to the `builds` branch.
3. The same files are uploaded as the `toonix-cs3-and-plugins-json` workflow artifact.

The workflow uses the built-in `GITHUB_TOKEN` with `permissions: contents: write`; no personal token is required. If `builds` is protected, allow GitHub Actions to push to it.

| Folder | Contents |
| --- | --- |
| `Toonix/` | Extension module (`com.toonix`): provider, player, link processing, metadata, settings, plugin entry |
| `assets/` | Logo, icon, README banner and preview graphics |
| `repo.json` | CloudStream repository manifest |
| `.github/workflows/build.yml` | Automatic build and publish workflow |

</details>

<p align="center">
  <sub>Toonix extension for CloudStream 3 / AnymeX · <a href="https://toonix.bond">toonix.bond</a></sub>
</p>
