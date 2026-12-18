"""Run the CHOMatrix browser interface in a local Streamlit session."""

import base64
import os
import re
from pathlib import Path

import streamlit as st

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "docs"


def page():
    """Use the same assets as the offline build, including any local results."""
    html = (WEB / "index.html").read_text(encoding="utf-8")
    html = re.sub(r'\?v=\d+(?=")', "", html)
    css = (WEB / "style.css").read_text(encoding="utf-8")
    html = html.replace(
        '<link rel="stylesheet" href="style.css">', f"<style>{css}</style>"
    )
    for name in re.findall(r'<script src="([\w.-]+)"></script>', html):
        source = (WEB / name).read_text(encoding="utf-8")
        html = html.replace(
            f'<script src="{name}"></script>', f"<script>{source}</script>"
        )
    shared = WEB / "data" / "results.json.gz"
    local = ROOT / "CHOMatrix.local.html"
    if shared.is_file() and os.getenv("CHOMATRIX_LOCAL_DATA") != "1":
        payload = base64.b64encode(shared.read_bytes()).decode("ascii")
        html = html.replace('id="bundle"', 'id="bundle" data-source="shared"')
        html = html.replace("<!--RESULTS-->", payload)
    elif local.is_file() and os.getenv("CHOMATRIX_LOCAL_DATA") == "1":
        match = re.search(
            r'<script id="bundle" type="application/octet-stream">([A-Za-z0-9+/=]+)</script>',
            local.read_text(encoding="utf-8"),
        )
        if match:
            html = html.replace("<!--RESULTS-->", match[1])
    return html


st.set_page_config(page_title="The CHOMatrix · NIIMBL", layout="wide")
st.markdown(
    "<style>.block-container {max-width:none;padding:0}header[data-testid=stHeader]{display:none}"
    "iframe[title='streamlit.components.v1.html']{height:100dvh}</style>",
    unsafe_allow_html=True,
)
if hasattr(st, "iframe"):
    st.iframe(page(), height="content")
else:
    import streamlit.components.v1 as components

    components.html(page(), height=950, scrolling=True)
