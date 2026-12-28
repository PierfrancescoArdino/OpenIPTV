"""Run in a Home Assistant Python environment: pytest tests_ha/test_bridge.py."""
import asyncio

from aiohttp import ClientSession, WSMsgType
import pytest

from custom_components.openiptv.bridge import Bridge, parse_state


def test_parse_state():
    state = parse_state({"phase": "playing", "visible": True, "kind": "episode",
                         "title": "Example", "duration": 120, "position": 45,
                         "season": 1, "episode": 2, "seekable": True,
                         "url": "not for export"})
    assert state["position"] == 45
    assert state["episode"] == 2
    assert state["catalogue"] is False
    assert "url" not in state
    assert parse_state({"phase": [], "visible": True}) is None
    assert parse_state({"phase": "playing", "visible": "yes"}) is None


@pytest.mark.asyncio
async def test_auth_state_command_and_disconnect(unused_tcp_port):
    token = "x" * 64
    bridge = Bridge("127.0.0.1", unused_tcp_port, "127.0.0.1", token)
    await bridge.start()
    try:
        async with ClientSession() as client:
            url = f"http://127.0.0.1:{unused_tcp_port}/"
            async with client.ws_connect(url) as ws:
                await ws.send_json({"type": "hello", "protocol": 1, "token": "wrong"})
                assert (await ws.receive()).type == WSMsgType.CLOSE
            async with client.ws_connect(url) as ws:
                await ws.send_json({"type": "hello", "protocol": 1, "token": token})
                assert await ws.receive_json() == {"type": "welcome", "protocol": 1}
                ready = asyncio.Event()
                unsub = bridge.subscribe(ready.set)
                await ws.send_json({"type": "state", "phase": "playing", "visible": True,
                                    "title": "Example", "kind": "movie"})
                await asyncio.wait_for(ready.wait(), 2)
                assert bridge.available and bridge.state["title"] == "Example"
                assert bridge.image is None
                pending = asyncio.create_task(bridge.command("pause"))
                command = await ws.receive_json()
                assert command["command"] == "pause"
                await ws.send_json({"type": "result", "id": command["id"], "ok": True})
                await asyncio.wait_for(pending, 2)
                ready.clear()
                await ws.close()
                await asyncio.wait_for(ready.wait(), 2)
                assert not bridge.available
                unsub()
    finally:
        await bridge.close()
