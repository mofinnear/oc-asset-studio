#[tokio::main]
async fn main() -> anyhow::Result<()> {
    oc_asset_studio::server::run_cli_server().await
}
