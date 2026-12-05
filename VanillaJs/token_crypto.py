"""
Encrypt/decrypt OAuth tokens before they touch SQLite.

Requires TOKEN_ENCRYPTION_KEY in the environment — generate one once with:
    python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
and store it in .env. Losing this key means every stored refresh_token becomes
unusable (accounts would need to be reconnected) — treat it like a password,
never commit it, and keep a backup somewhere safe.
"""

import os
from cryptography.fernet import Fernet

_key = os.environ["TOKEN_ENCRYPTION_KEY"]
_fernet = Fernet(_key.encode() if isinstance(_key, str) else _key)


def encrypt_token(plaintext: str) -> str:
    return _fernet.encrypt(plaintext.encode()).decode()


def decrypt_token(ciphertext: str) -> str:
    return _fernet.decrypt(ciphertext.encode()).decode()