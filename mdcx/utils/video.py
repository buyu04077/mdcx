import json
import os
import shutil
import subprocess
from pathlib import Path

try:
    import av
except ImportError:
    av = None


def get_video_metadata_pyav(p: Path) -> tuple[int, str]:
    if av is None:
        raise ImportError("Should not be called if pyav is not available")
    height = 0
    codec_fourcc = ""
    with av.open(p) as container:
        # 查找第一个视频流
        video_stream = next((s for s in container.streams.video), None)
        if video_stream:
            height = video_stream.height
            codec_fourcc = video_stream.codec_context.name.upper()
    return height, codec_fourcc


def get_video_metadata_ffmpeg(p: Path) -> tuple[int, str]:
    if shutil.which("ffprobe") is None:
        raise RuntimeError("当前版本无 opencv/pyav. 若想获取视频分辨率请安装 ffprobe 或改用带 opencv/pyav 版本.")
    # Use ffprobe to get video information
    cmd = ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_streams", str(p)]

    # macOS and Linux use default flags
    creationflags = 0
    # Windows use CREATE_NO_WINDOW to suppress the console window
    if os.name == "nt":
        creationflags = subprocess.CREATE_NO_WINDOW

    result = subprocess.run(cmd, capture_output=True, text=True, creationflags=creationflags)

    data = json.loads(result.stdout)

    # Find video stream
    video_stream = next((stream for stream in data["streams"] if stream["codec_type"] == "video"), None)

    if video_stream:
        height = int(video_stream["height"])
        codec_fourcc = video_stream["codec_name"].upper()
    else:
        height = 0
        codec_fourcc = ""
    return height, codec_fourcc


if av is not None:
    VIDEO_BACKEND = "pyav"
    get_video_metadata = get_video_metadata_pyav
else:
    VIDEO_BACKEND = "ffmpeg"
    get_video_metadata = get_video_metadata_ffmpeg


def get_video_metadata_url(
    url: str,
    headers: dict[str, str] | None = None,
    *,
    timeout: float = 12.0,
    verify_ssl: bool = True,
) -> tuple[int, str]:
    """通过 HTTP Range 直接读取远程视频文件头获取分辨率与编码，无需下载完整视频。"""
    header_str = "".join(f"{k}: {v}\r\n" for k, v in (headers or {}).items())
    if av is not None:
        opts: dict[str, str] = {
            "timeout": str(int(timeout * 1_000_000)),
            "rw_timeout": str(int(timeout * 1_000_000)),
        }
        if header_str:
            opts["headers"] = header_str
        if not verify_ssl:
            opts["tls_verify"] = "0"
        height = 0
        codec_fourcc = ""
        with av.open(url, options=opts, timeout=timeout) as container:
            video_stream = next((s for s in container.streams.video), None)
            if video_stream:
                height = video_stream.height or 0
                codec_fourcc = (video_stream.codec_context.name or "").upper()
        return height, codec_fourcc

    if shutil.which("ffprobe") is None:
        raise RuntimeError("当前环境无 pyav 或 ffprobe，无法探测远程视频分辨率")

    cmd = ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_streams"]
    if header_str:
        cmd.extend(["-headers", header_str])
    cmd.append(url)
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, creationflags=creationflags)
    data = json.loads(result.stdout or "{}")
    video_stream = next((stream for stream in data.get("streams", []) if stream.get("codec_type") == "video"), None)
    if video_stream:
        return int(video_stream.get("height", 0)), str(video_stream.get("codec_name", "")).upper()
    return 0, ""
