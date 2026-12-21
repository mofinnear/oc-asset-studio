#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

#[cfg(not(target_os = "windows"))]
fn main() -> anyhow::Result<()> {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    rt.block_on(oc_asset_studio::server::run_cli_server())
}

#[cfg(target_os = "windows")]
fn main() {
    if let Err(err) = run_desktop() {
        write_error_log(&format!("{:#}", err));
        std::process::exit(1);
    }
}

#[cfg(target_os = "windows")]
fn write_error_log(msg: &str) {
    let dir = oc_asset_studio::config::studio_dir();
    let _ = std::fs::create_dir_all(&dir);
    let log_path = dir.join("desktop-error.log");
    let content = format!("[OC Asset Studio Desktop Error]\n{}\n", msg);
    let _ = std::fs::write(&log_path, content);
}

#[cfg(target_os = "windows")]
fn is_dir_writable(dir: &std::path::Path) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".write_probe.tmp");
    match std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

#[cfg(target_os = "windows")]
fn configure_portable_env() {
    let exe_dir = match std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())) {
        Some(d) => d,
        None => return,
    };

    let env_studio_unset = std::env::var("OC_STUDIO_DIR")
        .map(|v| v.trim().is_empty())
        .unwrap_or(true);
    if env_studio_unset {
        let portable_data = exe_dir.join("data");
        let default_local_app_data = std::env::var("LOCALAPPDATA")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(|base| std::path::PathBuf::from(base).join("OC-Asset-Studio"));

        let use_portable = if portable_data.exists() {
            true
        } else if let Some(ref sys_dir) = default_local_app_data {
            !is_dir_writable(sys_dir)
        } else {
            true
        };

        if use_portable {
            std::env::set_var("OC_STUDIO_DIR", &portable_data);
        }
    }

    let env_dist_unset = std::env::var("OC_STUDIO_DIST_DIR")
        .map(|v| v.trim().is_empty())
        .unwrap_or(true);
    if env_dist_unset {
        let portable_dist = exe_dir.join("dist");
        if portable_dist.join("index.html").exists() {
            std::env::set_var("OC_STUDIO_DIST_DIR", &portable_dist);
        }
    }
}

#[cfg(target_os = "windows")]
fn load_window_icon() -> Option<tao::window::Icon> {
    const ICON_PNG: &[u8] = include_bytes!("../../assets/icon.png");
    let img = image::load_from_memory(ICON_PNG).ok()?.to_rgba8();
    let (width, height) = img.dimensions();
    tao::window::Icon::from_rgba(img.into_raw(), width, height).ok()
}

#[cfg(target_os = "windows")]
fn run_desktop() -> anyhow::Result<()> {
    use anyhow::Context;
    use std::sync::mpsc;
    use tao::{
        dpi::LogicalSize,
        event::{Event, WindowEvent},
        event_loop::{ControlFlow, EventLoop},
        platform::windows::WindowBuilderExtWindows,
        window::WindowBuilder,
    };
    use wry::{WebContext, WebViewBuilder};

    configure_portable_env();

    let std_listener = std::net::TcpListener::bind("127.0.0.1:8788")
        .or_else(|_| std::net::TcpListener::bind("127.0.0.1:0"))
        .context("绑定本地 HTTP 端口失败")?;
    let actual_port = std_listener
        .local_addr()
        .context("读取本地监听端口失败")?
        .port();
    std_listener
        .set_nonblocking(true)
        .context("设置 TcpListener 非阻塞模式失败")?;

    std::env::set_var("OC_STUDIO_PORT", actual_port.to_string());

    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    std::thread::spawn(move || {
        let rt = match tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
        {
            Ok(r) => r,
            Err(e) => {
                let _ = ready_tx.send(Err(format!("创建 Tokio 运行时失败: {e}")));
                return;
            }
        };

        rt.block_on(async move {
            let listener = match tokio::net::TcpListener::from_std(std_listener) {
                Ok(l) => l,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("转换 TcpListener 失败: {e}")));
                    return;
                }
            };
            if let Err(e) = oc_asset_studio::db::init_db() {
                let _ = ready_tx.send(Err(format!("初始化数据库失败: {e:#}")));
                return;
            }
            let _ = ready_tx.send(Ok(()));
            if let Err(e) = oc_asset_studio::server::serve_on_listener(listener, actual_port).await {
                write_error_log(&format!("HTTP 服务异常退出: {e:#}"));
            }
        });
    });

    match ready_rx.recv() {
        Ok(Ok(())) => {}
        Ok(Err(msg)) => anyhow::bail!(msg),
        Err(e) => anyhow::bail!("等待后台服务就绪失败: {e}"),
    }

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("OC Asset Studio")
        .with_inner_size(LogicalSize::new(1440.0, 900.0))
        .with_min_inner_size(LogicalSize::new(1024.0, 680.0))
        .with_window_icon(load_window_icon())
        .with_taskbar_icon(load_window_icon())
        .build(&event_loop)
        .context("创建桌面窗口失败")?;

    let webview_data_dir = oc_asset_studio::config::studio_dir().join("webview2");
    let _ = std::fs::create_dir_all(&webview_data_dir);
    let mut web_context = WebContext::new(Some(webview_data_dir));
    let url = format!("http://127.0.0.1:{}", actual_port);

    let _webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_url(&url)
        .with_back_forward_navigation_gestures(false)
        .build(&window)
        .context("初始化 WebView2 失败（请确认系统已安装 Microsoft Edge WebView2 Runtime）")?;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::LoopDestroyed => {
                std::process::exit(0);
            }
            _ => {}
        }
    });
}
