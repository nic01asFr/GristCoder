"""L'URL du widget posee par grist_view_create doit porter le jeton d'application.

Regression constatee en test reel : sans lui /register repond 401, le widget reste
« Deconnecte » et ne montre jamais les cards.
"""
import grist_coder as g


def test_url_defaut_porte_le_jeton(monkeypatch):
    monkeypatch.setattr(g, "APP_AUTH_TOKEN", "t0k&en")
    monkeypatch.setattr(g, "HOST_URL", "https://pod.example")
    monkeypatch.delenv("GRIST_CODER_WIDGET_URL", raising=False)
    monkeypatch.delenv("PUBLIC_URL", raising=False)
    assert g._coder_widget_url_defaut() == "https://pod.example/?app_token=t0k%26en"


def test_url_defaut_sans_garde_garde_le_slash_final(monkeypatch):
    monkeypatch.setattr(g, "APP_AUTH_TOKEN", "")
    monkeypatch.setattr(g, "HOST_URL", "https://pod.example")
    monkeypatch.delenv("GRIST_CODER_WIDGET_URL", raising=False)
    monkeypatch.delenv("PUBLIC_URL", raising=False)
    assert g._coder_widget_url_defaut() == "https://pod.example/"
