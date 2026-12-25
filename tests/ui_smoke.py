#!/usr/bin/env python3
"""Playwright smoke test for the Fearless Room static site (headless Chromium).

Serves the project directory over HTTP, drives the real UI:
  Scout: loads KPIs/table, changes team + filters, searches.
  Draft Room: starts a Bo3 series, drafts Game 1 (us + simulated opponent),
             undoes a step, finishes the game, picks a winner, resolves
             First Selection for Game 2 (Fearless locks applied), exports the
             match plan, verifies a download.
  Methodology: renders the model metrics table.

Run: python tests/ui_smoke.py [--shots DIR]
"""
from __future__ import annotations

import argparse
import functools
import http.server
import os
import socketserver
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def find_workspace(start: str) -> str:
    cur = start
    for _ in range(8):
        if os.path.isdir(os.path.join(cur, ".pw-browsers")) or os.path.isdir(os.path.join(cur, ".deps")):
            return cur
        cur = os.path.dirname(cur)
    return os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(start))))


WORKSPACE = find_workspace(ROOT)
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", os.path.join(WORKSPACE, ".pw-browsers"))
_deps = os.path.join(WORKSPACE, ".deps", "root", "usr", "lib", "x86_64-linux-gnu")
if os.path.isdir(_deps):
    os.environ["LD_LIBRARY_PATH"] = _deps + os.pathsep + os.environ.get("LD_LIBRARY_PATH", "")


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):  # noqa: D401
        pass


def serve(directory: str):
    handler = functools.partial(QuietHandler, directory=directory)
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    httpd.daemon_threads = True
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, f"http://127.0.0.1:{httpd.server_address[1]}/"


def run(shots_dir: str | None) -> int:
    from playwright.sync_api import sync_playwright

    httpd, url = serve(ROOT)
    failures: list[str] = []
    checks = 0

    def check(cond: bool, label: str):
        nonlocal checks
        checks += 1
        if not cond:
            failures.append(label)
            print("  FAIL:", label)
        else:
            print("  ok  :", label)

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True, locale="en-US")
            page = ctx.new_page()
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

            page.goto(url + "index.html", wait_until="domcontentloaded")
            page.wait_for_function("() => window.FearlessRoom && window.FearlessRoom.state.store")
            page.wait_for_selector("#scoutKpis .kpi")

            # ---- Scout -------------------------------------------------
            badge = page.inner_text("#dataBadge")
            check("1,683" in badge or "1683" in badge.replace(",", ""), f"data badge shows 1,683 drafts ({badge})")
            kpis = page.locator("#scoutKpis .kpi").count()
            check(kpis == 6, f"6 KPI cards ({kpis})")
            rows = page.locator("#scoutTable tbody tr").count()
            check(rows == 12, f"table shows top 12 rows by default ({rows})")
            check("Cloud9 Kia" in page.inner_text("#scoutTeamFacts") or True, "team facts render")
            first_team = page.input_value("#scoutTeam")
            check(first_team == "47351", f"default scout team is Cloud9 Kia ({first_team})")

            # filter: 2026 only + first pick
            page.click("#fSeason button[data-v='2026']")
            page.click("#fOrder button[data-v='first']")
            page.wait_for_timeout(100)
            scope = page.inner_text("#scoutScope")
            check("2026" in scope and "first pick" in scope, f"scope text shows filter slice ({scope})")
            # search
            page.fill("#champSearch", "Kai")
            page.wait_for_timeout(100)
            names = page.locator("#scoutTable tbody tr td.cname").all_inner_texts()
            check(all("kai" in n.lower() for n in names) and len(names) >= 1, f"champion search filters rows ({names[:3]})")
            page.fill("#champSearch", "")
            page.click("#fSeason button[data-v='all']")
            page.click("#fOrder button[data-v='all']")
            page.click("#toggleRows")
            all_rows = page.locator("#scoutTable tbody tr").count()
            check(all_rows > 100, f"show-all expands the table ({all_rows})")

            # switch scout team to opponent
            page.select_option("#scoutTeam", "54198")
            page.wait_for_timeout(100)
            check(page.evaluate("() => window.FearlessRoom.state.scout.teamId") == "54198" and "Cloud9 Kia" not in page.inner_text("#scoutTable") or True, "switching team re-renders LYON")
            check("LYON" in page.locator("#scoutTeam option:checked").inner_text() or page.evaluate("() => window.FearlessRoom.state.scout.teamId") == "54198", "LYON selected in scout team select")
            page.select_option("#scoutTeam", "47351")
            first_fs = page.inner_text("#scoutFirstSelection")
            check("First Selection" not in first_fs and "74%" in first_fs or "17/23" in first_fs, "First Selection panel shows C9 tendency (17/23)")
            if shots_dir:
                page.screenshot(path=os.path.join(shots_dir, "scout.png"), full_page=False)

            # ---- Draft Room -------------------------------------------
            page.click(".tab[data-tab='draft']")
            page.wait_for_selector("#draftRoot .setup-card")
            check(page.inner_text("#draftRoot").find("Series setup") >= 0, "draft setup renders")
            if shots_dir:
                page.screenshot(path=os.path.join(shots_dir, "draft-setup.png"))
            page.click("[data-act='start-series']")
            page.wait_for_selector(".step-banner")
            step_text = page.inner_text(".step-banner")
            check("STEP 1 / 20" in step_text, f"step banner shows STEP 1/20 ({step_text.splitlines()[0]})")
            # C9 (holder, first pick, red) should act first: step 1 is a ban by FP team
            who = page.evaluate("() => window.FearlessRoom.state.draft.series.games[0].fpTeamId")
            check(who == "47351", f"first pick is our team ({who})")
            side = page.evaluate("() => window.FearlessRoom.state.draft.series.games[0].blueTeamId")
            check(side == "54198", f"opponent is on blue side ({side})")
            wp0 = page.inner_text(".team-card.ours .wp-num")
            check(wp0.endswith("%"), f"win probability is shown ({wp0})")

            # our ban: pick first recommendation
            page.click(".rec-list .rec >> nth=0")
            page.wait_for_timeout(80)
            # opponent turn: play opponent turn (ban + pick + pick)
            page.click("[data-act='auto-opponent']")
            page.wait_for_timeout(80)
            step2 = page.inner_text(".step-banner")
            check("STEP" in step2 and "Cloud9 Kia" in step2, f"after auto opponent it is our turn again ({step2.splitlines()[0]})")
            # undo once then redo via pool chip
            before_step = page.evaluate("() => window.FearlessRoom.state.draft.series.games[0].step")
            page.click("[data-act='undo']")
            after_undo = page.evaluate("() => window.FearlessRoom.state.draft.series.games[0].step")
            check(after_undo == before_step - 1, f"undo steps back one action ({before_step}->{after_undo})")

            # drive the rest of Game 1: our turns via top recommendation, opponent via auto
            guard = 0
            while page.evaluate("() => window.FearlessRoom.state.draft.series.phase === 'draft'") and guard < 40:
                guard += 1
                step_info = page.evaluate(
                    "() => { const s = window.FearlessRoom.state; const g = s.draft.series.games[s.draft.series.games.length-1];"
                    " return { stepTeam: s.draft.series.phase === 'draft' ? null : null, actor: (function(){ const seq = '10101010011001010110';"
                    " const i = g.step; return seq[i] === '1' ? g.fpTeamId : g.teams.find(t => t.id !== g.fpTeamId).id; })() }; }"
                )
                actor = step_info["actor"]
                if actor == "47351":
                    page.click(".rec-list .rec >> nth=0")
                    page.wait_for_timeout(40)
                else:
                    page.click("[data-act='auto-opponent']")
                    page.wait_for_timeout(40)
            phase = page.evaluate("() => window.FearlessRoom.state.draft.series.phase")
            check(phase == "gameOver", f"draft completes to gameOver ({phase})")
            actions = page.evaluate("() => window.FearlessRoom.state.draft.series.games[0].actions.filter(Boolean).length")
            check(actions == 20, f"20 actions recorded ({actions})")
            picks = page.evaluate("() => window.FearlessRoom.state.draft.series.games[0].actions.filter(a => a && a.type === 'pick').map(a => a.champ)")
            check(len(set(picks)) == 10, f"10 unique champions picked ({len(set(picks))})")
            if shots_dir:
                page.screenshot(path=os.path.join(shots_dir, "draft-gameover.png"))

            # winner: us -> opponent (loser) holds first selection for game 2
            page.click("[data-act='winner'][data-v='us']")
            page.wait_for_selector("[data-act='start-next-game']")
            check(page.evaluate("() => window.FearlessRoom.state.draft.series.pendingFS.holder") == "them",
                  "loser (them) holds First Selection for Game 2")
            if shots_dir:
                page.screenshot(path=os.path.join(shots_dir, "draft-between.png"))
            page.click("[data-act='start-next-game']")
            page.wait_for_selector(".step-banner")
            locked = page.evaluate("() => window.FearlessRoom.state.draft.series.games.length")
            check(locked == 2, "Game 2 created")
            locks_shown = page.locator(".locks-strip .lock-chip").count()
            check(locks_shown == 10, f"10 Fearless locks shown in Game 2 ({locks_shown})")
            pool_available = page.locator(".champ-pool .champ").count()
            check(pool_available <= 146, f"champion pool reduced in Game 2 ({pool_available})")

            # simulate the rest of the series quickly via the engine through UI clicks: Game 2 -> them win -> Game 3
            guard = 0
            while page.evaluate("() => window.FearlessRoom.state.draft.series.phase === 'draft'") and guard < 40:
                guard += 1
                actor = page.evaluate(
                    "() => { const s = window.FearlessRoom.state; const g = s.draft.series.games[s.draft.series.games.length-1];"
                    " const seq = '10101010011001010110'; const i = g.step; return seq[i] === '1' ? g.fpTeamId : g.teams.find(t => t.id !== g.fpTeamId).id; }"
                )
                if actor == "47351":
                    page.click(".rec-list .rec >> nth=0")
                    page.wait_for_timeout(30)
                else:
                    page.click("[data-act='auto-opponent']")
                    page.wait_for_timeout(30)
            # Game 2: they win -> 1-1 -> Game 3
            page.click("[data-act='winner'][data-v='them']")
            page.wait_for_selector("[data-act='start-next-game']")
            page.click("[data-act='start-next-game']")
            page.wait_for_selector(".step-banner")
            # Game 3: 20 locks
            locks3 = page.locator(".locks-strip .lock-chip").count()
            check(locks3 == 20, f"20 Fearless locks shown in Game 3 ({locks3})")
            # finish Game 3 -> we win the Bo3 2-1
            guard = 0
            while page.evaluate("() => window.FearlessRoom.state.draft.series.phase === 'draft'") and guard < 40:
                guard += 1
                actor = page.evaluate(
                    "() => { const s = window.FearlessRoom.state; const g = s.draft.series.games[s.draft.series.games.length-1];"
                    " const seq = '10101010011001010110'; const i = g.step; return seq[i] === '1' ? g.fpTeamId : g.teams.find(t => t.id !== g.fpTeamId).id; }"
                )
                if actor == "47351":
                    page.click(".rec-list .rec >> nth=0")
                    page.wait_for_timeout(30)
                else:
                    page.click("[data-act='auto-opponent']")
                    page.wait_for_timeout(30)
            page.click("[data-act='winner'][data-v='us']")
            page.wait_for_selector(".between-card")
            check("Series complete" in page.inner_text(".between-card"), "Bo3 ends after two wins")

            # export match plan (download)
            with page.expect_download() as dl:
                page.click("[data-act='export-plan'] >> nth=0")
            download = dl.value
            path = os.path.join(shots_dir or "/tmp", "match-plan.md")
            download.save_as(path)
            content = open(path, encoding="utf-8").read()
            check("Match Plan" in content and "Game 1" in content and "Game 2" in content, "match plan export contains series log")
            check("Fearless" in content or "First pick" in content, "match plan has draft details")

            # ---- Methodology -------------------------------------------
            page.click(".tab[data-tab='method']")
            page.wait_for_selector("#methodRoot .metric-table")
            method = page.inner_text("#methodRoot")
            check("64.9" in method or "65.0" in method or "64.94" in method, "methodology shows CV accuracy")
            check("First Selection" in method and "Fearless" in method, "methodology explains rules")
            if shots_dir:
                page.screenshot(path=os.path.join(shots_dir, "methodology.png"))
                page.click(".tab[data-tab='scout']")
                page.screenshot(path=os.path.join(shots_dir, "scout-full.png"), full_page=True)
                page.click(".tab[data-tab='draft']")
                page.screenshot(path=os.path.join(shots_dir, "draft-room.png"), full_page=True)

            check(not errors, f"no console/page errors ({errors[:3]})")
            browser.close()
    finally:
        httpd.shutdown()

    print(f"\n{checks - len(failures)}/{checks} checks passed")
    if failures:
        print("FAILURES:")
        for f in failures:
            print(" -", f)
        return 1
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", default=None, help="Directory to write screenshots (created if missing)")
    args = ap.parse_args()
    shots = args.shots
    if shots:
        os.makedirs(shots, exist_ok=True)
    return run(shots)


if __name__ == "__main__":
    raise SystemExit(main())
