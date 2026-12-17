"""Les tests importent le serveur tel quel : un seul fichier, aucune configuration."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
