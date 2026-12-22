//! The feed's GitHub source against a fake GitHub: what is offered, what is
//! refused, what survives an outage, and the dedicated update server.

mod common;

use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router, routing::get};
use common::TestServer;
use jft_server::config::GithubUpdatesConfig;
use jft_server::github_updates::{GithubUpdates, standalone_router};
use reqwest::Method;
use serde_json::{Value, json};
use sha2::Digest;

#[derive(Clone, Default)]
struct Fake {
  base: Arc<Mutex<String>>,
  releases: Arc<Mutex<Vec<Value>>>,
  sums: Arc<Mutex<String>>,
  fail: Arc<AtomicU16>,
  downloads: Arc<AtomicUsize>,
  not_modified: Arc<AtomicUsize>,
}

fn hex64(c: char) -> String {
  c.to_string().repeat(64)
}

impl Fake {
  async fn start() -> Self {
    let fake = Self::default();
    let app = Router::new()
      .route("/repos/JFT-git/donutbrowser/releases", get(list))
      .route("/dl/{tag}/SHA256SUMS.txt", get(sums))
      .with_state(fake.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    *fake.base.lock().unwrap() = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    fake
  }

  fn config(&self) -> GithubUpdatesConfig {
    GithubUpdatesConfig {
      repository: "JFT-git/donutbrowser".into(),
      api_url: self.base.lock().unwrap().clone(),
      token: None,
      interval: Duration::from_secs(600),
    }
  }

  fn release(&self, tag: &str, prerelease: bool, digest: char, with_sums: bool) -> Value {
    let base = self.base.lock().unwrap().clone();
    let mut assets = vec![json!({
      "name": "JFT.Browser_aarch64.dmg", "size": 10,
      "browser_download_url": format!("{base}/dl/{tag}/JFT.Browser_aarch64.dmg"),
      "digest": format!("sha256:{}", hex64(digest)),
    })];
    if with_sums {
      let text = self.sums.lock().unwrap().clone();
      assets.push(json!({
        "name": "SHA256SUMS.txt", "size": text.len(),
        "browser_download_url": format!("{base}/dl/{tag}/SHA256SUMS.txt"),
        "digest": format!("sha256:{}", hex::encode(sha2::Sha256::digest(text.as_bytes()))),
      }));
    }
    json!({ "tag_name": tag, "name": tag, "body": "notes", "draft": false,
      "prerelease": prerelease, "published_at": "2026-12-22T10:00:00Z", "assets": assets })
  }
}

async fn list(State(fake): State<Fake>, headers: HeaderMap) -> Response {
  let fail = fake.fail.load(Ordering::SeqCst);
  if fail != 0 {
    return StatusCode::from_u16(fail).unwrap().into_response();
  }
  let releases = fake.releases.lock().unwrap().clone();
  let etag = format!("\"{}\"", releases.len());
  if headers.get("if-none-match").and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
    fake.not_modified.fetch_add(1, Ordering::SeqCst);
    return StatusCode::NOT_MODIFIED.into_response();
  }
  ([("etag", etag)], Json(releases)).into_response()
}

async fn sums(State(fake): State<Fake>, Path(_tag): Path<String>) -> String {
  fake.downloads.fetch_add(1, Ordering::SeqCst);
  fake.sums.lock().unwrap().clone()
}

async fn fake_with_releases() -> Fake {
  let fake = Fake::start().await;
  *fake.sums.lock().unwrap() = format!("{}  JFT.Browser_aarch64.dmg\n", hex64('a'));
  let releases = vec![
    fake.release("v0.39.0", false, 'a', true),
    fake.release("v0.40.0", false, 'a', true),
    fake.release("v0.41.0-beta.1", true, 'a', true),
    fake.release("v0.42.0", false, 'b', true),
    fake.release("v0.43.0", false, 'a', false),
    fake.release("not-a-version", false, 'a', true),
  ];
  *fake.releases.lock().unwrap() = releases;
  fake
}

fn tags(feed: &Value) -> Vec<&str> {
  feed
    .as_array()
    .unwrap()
    .iter()
    .map(|r| r["tag_name"].as_str().unwrap())
    .collect()
}

#[tokio::test]
async fn the_dedicated_server_offers_verified_releases_and_survives_an_outage() {
  let fake = fake_with_releases().await;
  let updates = Arc::new(GithubUpdates::new(fake.config()).unwrap());
  let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
  let base = format!("http://{}", listener.local_addr().unwrap());
  let router = standalone_router(updates.clone());
  tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
  let feed = |channel: &str| {
    let url = format!("{base}/api/v1/updates/releases?channel={channel}");
    async move { reqwest::get(url).await.unwrap() }
  };

  assert_eq!(feed("stable").await.status(), 503, "nothing read yet");
  updates.refresh().await.unwrap();

  let stable: Value = feed("stable").await.json().await.unwrap();
  assert_eq!(
    tags(&stable),
    ["v0.40.0", "v0.39.0"],
    "a digest mismatch, missing checksums and an odd tag are not offered"
  );
  let names: Vec<_> = stable[0]["assets"]
    .as_array()
    .unwrap()
    .iter()
    .map(|a| a["name"].as_str().unwrap())
    .collect();
  assert_eq!(names, ["JFT.Browser_aarch64.dmg", "SHA256SUMS.txt"]);
  assert_eq!(
    stable[0]["assets"][0]["digest"],
    format!("sha256:{}", hex64('a'))
  );
  let beta: Value = feed("beta").await.json().await.unwrap();
  assert_eq!(tags(&beta), ["v0.41.0-beta.1", "v0.40.0", "v0.39.0"]);
  assert_eq!(feed("odd").await.status(), 422);

  fake.fail.store(403, Ordering::SeqCst);
  assert!(updates.refresh().await.is_err());
  let kept: Value = feed("stable").await.json().await.unwrap();
  assert_eq!(tags(&kept), ["v0.40.0", "v0.39.0"]);
  let status: Value = reqwest::get(format!("{base}/api/v1/updates/status"))
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
  assert_eq!(status["latest_stable"], "v0.40.0");
  assert!(status["last_error"].as_str().unwrap().contains("403"));
}

#[tokio::test]
async fn an_unchanged_list_costs_one_conditional_request() {
  let fake = Fake::start().await;
  *fake.sums.lock().unwrap() = format!("{}  JFT.Browser_aarch64.dmg\n", hex64('a'));
  let first = fake.release("v0.39.0", false, 'a', true);
  *fake.releases.lock().unwrap() = vec![first];
  let updates = GithubUpdates::new(fake.config()).unwrap();
  updates.refresh().await.unwrap();
  updates.refresh().await.unwrap();
  assert_eq!(fake.not_modified.load(Ordering::SeqCst), 1);

  let second = fake.release("v0.40.0", false, 'a', true);
  fake.releases.lock().unwrap().push(second);
  updates.refresh().await.unwrap();
  assert_eq!(updates.releases().len(), 2);
  assert_eq!(
    fake.downloads.load(Ordering::SeqCst),
    2,
    "a verified release is not downloaded again"
  );
}

#[tokio::test]
async fn the_full_server_lists_github_beside_its_own_releases() {
  let fake = fake_with_releases().await;
  let config = fake.config();
  let server = TestServer::start_with(|c| c.github_updates = Some(config)).await;
  let root = server.super_admin().await;
  let own = json!({ "channel": "stable", "version": "0.40.0", "name": "own build", "assets": [
    { "name": "own.dmg", "url": "https://downloads.example.test/own.dmg", "size": 1, "sha256": hex64('c') }] });
  assert_eq!(
    server.post("/api/v1/updates/releases", &root, own).await.0,
    StatusCode::CREATED
  );
  server.github_refresh().await;
  let (status, feed) = server
    .call(Method::GET, "/api/v1/updates/releases", None, None)
    .await;
  assert_eq!(status, StatusCode::OK);
  assert_eq!(tags(&feed), ["v0.40.0", "v0.39.0"]);
  assert_eq!(feed[0]["name"], "own build", "the published one wins");
  let (_, source) = server
    .call(Method::GET, "/api/v1/updates/status", None, None)
    .await;
  assert_eq!(source["repository"], "JFT-git/donutbrowser");
  assert_eq!(source["loaded"], true);
}
