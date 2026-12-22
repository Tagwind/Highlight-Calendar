"""The Hermes setup script's small pieces (integrations/hermes-setup/setup_hermes.py): Docker Desktop paths, .env
editing, reading Hermes' config lists, and how Hermes reaches the calendar. The rest talks to Docker and the network,
and is tried on a real PC."""
import importlib.util
import os

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
spec = importlib.util.spec_from_file_location(
    "setup_hermes", os.path.join(REPO, "integrations", "hermes-setup", "setup_hermes.py"))
sh = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sh)

assert sh.host_path("/run/desktop/mnt/host/c/Users/anna/.hermes") == "C:/Users/anna/.hermes"
assert sh.host_path("C:/Users/anna/.hermes") == "C:/Users/anna/.hermes"
assert sh.host_path("/home/pi/.hermes") == "/home/pi/.hermes"
print("1 ok: Docker Desktop's mount paths become this PC's")

lines = ["# Hermes", "EMAIL_ADDRESS=", "export EMAIL_PASSWORD='abc'", "# WEBHOOK_PORT=1", "OTHER=x"]
assert sh.env_value(lines, "EMAIL_PASSWORD") == "abc" and sh.env_value(lines, "EMAIL_ADDRESS") == ""
assert sh.env_value(lines, "WEBHOOK_PORT") == ""  # commented out
out = sh.set_env(lines, {"EMAIL_ADDRESS": "cal@gmail.com", "WEBHOOK_PORT": "8644"})
assert out[:3] == ["# Hermes", "EMAIL_ADDRESS=cal@gmail.com", "export EMAIL_PASSWORD='abc'"], out
assert out[3] == "# WEBHOOK_PORT=1" and out[-1] == "WEBHOOK_PORT=8644" and "OTHER=x" in out
print("2 ok: .env keys are set in place or added, comments and other keys kept")

assert sh.yaml_list("  - highlight-calendar\n  - web") == ["highlight-calendar", "web"]
assert sh.yaml_list("[a, 'b']") == ["a", "b"]
assert sh.yaml_list("Config key not set: platform_toolsets.webhook") == []
assert sh.with_item(["a"], "b") == ["a", "b"] and sh.with_item(["b"], "b") == ["b"]
assert sh.as_yaml_list(["highlight-calendar"]) == "[highlight-calendar]"
print("3 ok: Hermes' config lists are read and extended, never duplicated")

assert sh.tools_url("192.168.1.50", "192.168.1.20") == "http://192.168.1.50:5000"
assert sh.tools_url("192.168.1.20", "192.168.1.20") == "http://host.docker.internal:5000"
assert sh.tools_url("127.0.0.1", "127.0.0.1") == "http://host.docker.internal:5000"
assert sh.tools_url("192.168.1.50", "192.168.1.20", 8080) == "http://192.168.1.50:8080"
print("4 ok: Hermes reaches a calendar on the Pi by its IP, and one on this PC through Docker's host name")

assert sh.model_for(True) == "qwen3.5:9b" and sh.model_for(False) == "qwen3.5:4b"
both = sh.compose_text({"ollama", "hermes"}, True, "C:\\Users\\a b\\highlight-ai\\hermes", "/x/tools", None)
assert "driver: nvidia" in both and '"C:/Users/a b/highlight-ai/hermes:/opt/data"' in both, both
assert '"/x/tools:/opt/highlight-mcp:ro"' in both and '"8644:8644"' in both and '"11434:11434"' in both
assert "host.docker.internal:host-gateway" in both and "HERMES_UID" not in both
assert "\nvolumes:\n  ollama:\n    name: ollama" in both and "external" not in both
assert "    external: true" in sh.compose_text({"ollama"}, True, old_volume=True)  # the models from before
cpu = sh.compose_text({"ollama"}, False)
assert "nvidia" not in cpu and "hermes" not in cpu, cpu
linux = sh.compose_text({"hermes"}, False, "/home/pi/highlight-ai/hermes", "/home/pi/highlight-ai/tools",
                        ("1000", "1000"))
assert "HERMES_UID=1000" in linux and "ollama/ollama" not in linux and "volumes:\n  ollama" not in linux, linux
config = sh.first_config("qwen3.5:4b")
assert "default: qwen3.5:4b" in config and "host.docker.internal:11434/v1" in config
print("5 ok: the compose file: a graphics card only when there is one, Hermes' folders, its user on Linux")

print("\nALL PASSED")
