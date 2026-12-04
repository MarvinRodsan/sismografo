# Capturas del dashboard con Playwright. Uso: capturas.py CARPETA PREFIJO USUARIO CLAVE
import sys, time
from playwright.sync_api import sync_playwright
out, pref, usr, clave = sys.argv[1:5]
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1366, "height": 900})
    pg.goto("http://localhost:5000/login")
    pg.screenshot(path=f"{out}/{pref}_00_login.png")
    pg.fill("#usuario", usr); pg.fill("#clave", clave); pg.click("button[type=submit], input[type=submit]")
    pg.wait_for_load_state("networkidle"); time.sleep(6)   # deja que el dashboard cargue datos y el sismograma
    pg.screenshot(path=f"{out}/{pref}_01_dashboard.png", full_page=True)
    print("titulo:", pg.title(), "| url:", pg.url)
    print("secciones (h2/h3):", [t.strip() for t in pg.locator("h2, h3").all_inner_texts()][:20])
    print("botones:", [t.strip() for t in pg.locator("button").all_inner_texts() if t.strip()][:25])
    b.close()
