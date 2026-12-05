"""
The single shared APScheduler instance. Kept in its own module (rather than
inside app.py) so both app.py and blueprints/settings.py can import and
control the same scheduler without a circular import.
"""

from apscheduler.schedulers.background import BackgroundScheduler

scheduler = BackgroundScheduler()