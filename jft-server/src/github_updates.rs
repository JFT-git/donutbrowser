//! The update feed's GitHub source: watches the releases of one repository and
//! serves them to desktop apps, so a new version needs no manual publishing.
//!
//! A release is offered only when its `SHA256SUMS.txt` is there and agrees with
//! the digests GitHub computed. A failed check keeps the last good list. It runs
//! inside `jft-server serve`, or alone as `jft-server updates` with no database.

use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use anyhow::{Context, bail};
use axum::extract::{Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, SecondsFormat, Utc};
use reqwest::header::{ACCEPT, ETAG, IF_NONE_MATCH};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::config::GithubUpdatesConfig;
use crate::routes::updates::{
  CHECKSUMS_ASSET, GithubAsset, GithubRelease, channel_of, feed_for, normalize_sha256,
};

const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(60);
/// A checksum file is a few lines; anything larger is not one.
const MAX_CHECKSUMS_BYTES: usize = 256 * 1024;

#[derive(Deserialize, Clone, PartialEq)]
struct RawAsset {
  name: String,
  browser_download_url: String,
  size: i64,
  #[serde(default)]
  digest: Option<String>,
}

#[derive(Deserialize)]
struct RawRelease {
  tag_name: String,
  #[serde(default)]
  name: Option<String>,
  #[serde(default)]
  body: Option<String>,
  #[serde(default)]
  published_at: Option<DateTime<Utc>>,
  #[serde(default)]
  draft: bool,
  #[serde(default)]
  prerelease: bool,
  #[serde(default)]
  assets: Vec<RawAsset>,
}

#[derive(Default)]
struct Feed {
  releases: Vec<GithubRelease>,
  /// Assets of each tag as last verified: unchanged ones skip the download.
  verified: HashMap<String, (Vec<RawAsset>, Vec<GithubAsset>)>,
  etag: Option<String>,
  loaded: bool,
  checked_at: Option<DateTime<Utc>>,
  last_error: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct UpdateSourceStatus {
  /// `owner/name`, or null when this server does not watch GitHub.
  pub repository: Option<String>,
  /// Whether a list was read from GitHub since the start.
  pub loaded: bool,
  /// The last check that succeeded.
  pub checked_at: Option<String>,
  /// Why the last check failed; null after a good one.
  pub last_error: Option<String>,
  pub latest_stable: Option<String>,
  pub latest_beta: Option<String>,
}

pub struct GithubUpdates {
  config: GithubUpdatesConfig,
  http: reqwest::Client,
  feed: RwLock<Feed>,
}

/// `<sha256>  <file>` lines, as `sha256sum` writes them (`*file` in binary mode).
fn parse_checksums(text: &str) -> HashMap<String, String> {
  text
    .lines()
    .filter_map(|line| {
      let (hash, name) = line.trim().split_once(char::is_whitespace)?;
      let name = name.trim_start().trim_start_matches('*');
      Some((name.to_string(), normalize_sha256(hash).ok()?))
    })
    .collect()
}

/// The files the checksum list vouches for. A digest GitHub computed that
/// differs from the list refuses the whole release.
fn verify_assets(
  assets: &[RawAsset],
  sums: &HashMap<String, String>,
) -> anyhow::Result<Vec<GithubAsset>> {
  let mut out = Vec::new();
  for asset in assets.iter().filter(|a| a.name != CHECKSUMS_ASSET) {
    let Some(expected) = sums.get(&asset.name) else {
      continue;
    };
    if let Some(digest) = &asset.digest
      && normalize_sha256(digest).ok().as_ref() != Some(expected)
    {
      bail!("{} differs from {CHECKSUMS_ASSET}", asset.name);
    }
    out.push(GithubAsset {
      name: asset.name.clone(),
      browser_download_url: asset.browser_download_url.clone(),
      size: asset.size,
      digest: format!("sha256:{expected}"),
    });
  }
  if out.is_empty() {
    bail!("{CHECKSUMS_ASSET} names none of its files");
  }
  Ok(out)
}

impl GithubUpdates {
  pub fn new(config: GithubUpdatesConfig) -> anyhow::Result<Self> {
    Ok(Self {
      http: reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("jft-server/", env!("CARGO_PKG_VERSION")))
        .build()?,
      config,
      feed: RwLock::default(),
    })
  }

  fn read(&self) -> std::sync::RwLockReadGuard<'_, Feed> {
    self.feed.read().unwrap_or_else(|p| p.into_inner())
  }

  fn write(&self) -> std::sync::RwLockWriteGuard<'_, Feed> {
    self.feed.write().unwrap_or_else(|p| p.into_inner())
  }

  pub fn releases(&self) -> Vec<GithubRelease> {
    self.read().releases.clone()
  }

  pub fn status(&self) -> UpdateSourceStatus {
    let feed = self.read();
    let latest = |channel| {
      feed_for(channel, feed.releases.clone())
        .first()
        .map(|r| r.tag_name.clone())
    };
    UpdateSourceStatus {
      repository: Some(self.config.repository.clone()),
      loaded: feed.loaded,
      checked_at: feed
        .checked_at
        .map(|t| t.to_rfc3339_opts(SecondsFormat::Secs, true)),
      last_error: feed.last_error.clone(),
      latest_stable: latest("stable"),
      latest_beta: latest("beta"),
    }
  }

  /// Asks GitHub once. On failure the last good list stays.
  pub async fn refresh(&self) -> anyhow::Result<()> {
    let result = self.fetch().await;
    let mut feed = self.write();
    match &result {
      Ok(()) => {
        feed.loaded = true;
        feed.checked_at = Some(Utc::now());
        feed.last_error = None;
      }
      Err(error) => feed.last_error = Some(format!("{error:#}")),
    }
    result
  }

  async fn fetch(&self) -> anyhow::Result<()> {
    let url = format!(
      "{}/repos/{}/releases?per_page=30",
      self.config.api_url, self.config.repository
    );
    let mut request = self
      .http
      .get(url)
      .header(ACCEPT, "application/vnd.github+json");
    if let Some(token) = &self.config.token {
      request = request.bearer_auth(token);
    }
    if let Some(etag) = self.read().etag.clone() {
      request = request.header(IF_NONE_MATCH, etag);
    }
    let response = request.send().await.context("GitHub is unreachable")?;
    if response.status() == StatusCode::NOT_MODIFIED {
      return Ok(());
    }
    if !response.status().is_success() {
      bail!("GitHub answered {}", response.status());
    }
    let etag = response
      .headers()
      .get(ETAG)
      .and_then(|v| v.to_str().ok())
      .map(str::to_string);
    let raw: Vec<RawRelease> = response.json().await.context("GitHub's release list")?;

    let mut releases = Vec::new();
    let mut verified = HashMap::new();
    let mut complete = true;
    for release in raw.into_iter().filter(|r| !r.draft) {
      let Some(published_at) = release.published_at else {
        continue;
      };
      if channel_of(&release.tag_name, release.prerelease).is_none() {
        continue;
      }
      let known = self.read().verified.get(&release.tag_name).cloned();
      let assets = match known {
        Some((raw, assets)) if raw == release.assets => assets,
        _ => match self.verified_assets(&release).await {
          Ok(assets) => assets,
          Err(error) => {
            // The checksums may still be uploading: without the ETag the next
            // check looks at this release again.
            complete = false;
            tracing::warn!(tag = %release.tag_name, error = %format!("{error:#}"), "GitHub release not offered");
            continue;
          }
        },
      };
      verified.insert(release.tag_name.clone(), (release.assets, assets.clone()));
      releases.push(GithubRelease {
        name: release
          .name
          .filter(|n| !n.is_empty())
          .unwrap_or_else(|| release.tag_name.clone()),
        body: release.body.unwrap_or_default(),
        published_at: published_at.to_rfc3339_opts(SecondsFormat::Secs, true),
        prerelease: release.prerelease,
        tag_name: release.tag_name,
        assets,
      });
    }
    tracing::info!(repository = %self.config.repository, releases = releases.len(), "GitHub releases read");
    let mut feed = self.write();
    feed.releases = releases;
    feed.verified = verified;
    feed.etag = etag.filter(|_| complete);
    Ok(())
  }

  async fn verified_assets(&self, release: &RawRelease) -> anyhow::Result<Vec<GithubAsset>> {
    let sums = release
      .assets
      .iter()
      .find(|a| a.name == CHECKSUMS_ASSET)
      .with_context(|| format!("no {CHECKSUMS_ASSET} yet"))?;
    let response = self
      .http
      .get(&sums.browser_download_url)
      .send()
      .await?
      .error_for_status()?;
    let text = response.text().await?;
    if text.len() > MAX_CHECKSUMS_BYTES {
      bail!("{CHECKSUMS_ASSET} is too large");
    }
    let digest = crate::util::sha256_hex(text.as_bytes());
    if let Some(expected) = &sums.digest
      && normalize_sha256(expected).ok().as_ref() != Some(&digest)
    {
      bail!("{CHECKSUMS_ASSET} differs from GitHub's digest");
    }
    let mut assets = verify_assets(&release.assets, &parse_checksums(&text))?;
    // The desktop app checks every download against this file.
    assets.push(GithubAsset {
      name: CHECKSUMS_ASSET.to_string(),
      browser_download_url: sums.browser_download_url.clone(),
      size: sums.size,
      digest: format!("sha256:{digest}"),
    });
    Ok(assets)
  }

  /// Checks now and then every interval, for the life of the process; a
  /// failed check is tried again after a minute.
  pub fn spawn(self: &Arc<Self>) {
    let this = self.clone();
    tokio::spawn(async move {
      loop {
        let wait = match this.refresh().await {
          Ok(()) => this.config.interval,
          Err(error) => {
            tracing::warn!(error = %format!("{error:#}"), "GitHub release check failed");
            RETRY_AFTER_FAILURE.min(this.config.interval)
          }
        };
        tokio::time::sleep(wait).await;
      }
    });
  }
}

#[derive(Deserialize)]
struct ChannelQuery {
  channel: Option<String>,
}

fn refusal(status: StatusCode, code: &str, message: &str) -> Response {
  (
    status,
    Json(serde_json::json!({ "error": { "code": code, "message": message } })),
  )
    .into_response()
}

async fn standalone_releases(
  State(updates): State<Arc<GithubUpdates>>,
  Query(query): Query<ChannelQuery>,
) -> Response {
  let channel = query.channel.as_deref().unwrap_or("stable");
  if !matches!(channel, "stable" | "beta" | "nightly") {
    return refusal(
      StatusCode::UNPROCESSABLE_ENTITY,
      "validation_failed",
      "channel must be stable, beta or nightly",
    );
  }
  if !updates.read().loaded {
    return refusal(
      StatusCode::SERVICE_UNAVAILABLE,
      "updates_not_loaded",
      "no release list has been read from GitHub yet",
    );
  }
  (
    [(header::CACHE_CONTROL, "public, max-age=60")],
    Json(feed_for(channel, updates.releases())),
  )
    .into_response()
}

/// The dedicated update server: the same feed address the desktop app reads
/// from a full JFT Server, and nothing else.
pub fn standalone_router(updates: Arc<GithubUpdates>) -> Router {
  Router::new()
    .route("/api/v1/updates/releases", get(standalone_releases))
    .route(
      "/api/v1/updates/status",
      get(|State(u): State<Arc<GithubUpdates>>| async move { Json(u.status()) }),
    )
    .route(
      "/api/v1/health",
      get(|| async { Json(serde_json::json!({ "status": "ok" })) }),
    )
    .route(
      "/api/v1/ready",
      get(|State(u): State<Arc<GithubUpdates>>| async move {
        if u.read().loaded {
          StatusCode::OK
        } else {
          StatusCode::SERVICE_UNAVAILABLE
        }
      }),
    )
    .with_state(updates)
}

#[cfg(test)]
mod tests {
  use super::*;

  fn asset(name: &str, digest: Option<char>) -> RawAsset {
    RawAsset {
      name: name.to_string(),
      browser_download_url: format!("https://example.test/{name}"),
      size: 1,
      digest: digest.map(|c| format!("sha256:{}", c.to_string().repeat(64))),
    }
  }

  #[test]
  fn checksum_lines_in_both_sha256sum_modes_are_read() {
    let sums = parse_checksums(&format!(
      "{}  a b.dmg\n{} *c.exe\nnot-a-hash  d\n",
      "a".repeat(64),
      "C".repeat(64)
    ));
    assert_eq!(sums["a b.dmg"], "a".repeat(64));
    assert_eq!(sums["c.exe"], "c".repeat(64));
    assert_eq!(sums.len(), 2);
  }

  #[test]
  fn a_file_that_differs_from_the_list_refuses_the_release() {
    let sums = parse_checksums(&format!("{}  a.dmg\n", "a".repeat(64)));
    let ok = verify_assets(
      &[asset("a.dmg", Some('a')), asset("extra.txt", None)],
      &sums,
    )
    .unwrap();
    assert_eq!(ok.len(), 1, "a file the list does not name is left out");
    assert!(verify_assets(&[asset("a.dmg", Some('b'))], &sums).is_err());
    assert!(verify_assets(&[asset("other.dmg", None)], &sums).is_err());
  }
}
