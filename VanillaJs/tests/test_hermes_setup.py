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
print("4 ok: Hermes reaches a calendar on the Pi by its IP, and one on this PC through Docker's host name")

print("\nALL PASSED")
