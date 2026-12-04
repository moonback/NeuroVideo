import { useSession } from './store';

// Dictionnaires de l'interface. Le français est la langue par défaut ; ajouter une langue = ajouter un dictionnaire.
const fr = {
  'nav.dashboard': 'Tableau de bord',
  'nav.newProject': 'Nouveau projet',
  'nav.generate': 'Génération IA',
  'nav.editor': 'Éditeur vidéo',
  'nav.projects': 'Mes projets',
  'nav.media': 'Bibliothèque',
  'nav.storyboards': 'Storyboards',
  'nav.scripts': 'Scripts IA',
  'nav.models': 'Modèles IA',
  'nav.history': 'Historique',
  'nav.credits': 'Crédits',
  'nav.settings': 'Paramètres',
  'nav.admin': 'Administration',
  'nav.create': 'Créer',
  'nav.library': 'Bibliothèque',
  'nav.account': 'Compte',
  'top.search': 'Rechercher un projet, un média…',
  'top.credits': 'crédits',
  'top.logout': 'Se déconnecter',
  'top.notifications': 'Notifications',
  'top.noNotifications': 'Aucune notification',
  'top.markAll': 'Tout marquer comme lu',
};
type Key = keyof typeof fr;
const en: Record<Key, string> = {
  'nav.dashboard': 'Dashboard',
  'nav.newProject': 'New project',
  'nav.generate': 'AI generation',
  'nav.editor': 'Video editor',
  'nav.projects': 'My projects',
  'nav.media': 'Media library',
  'nav.storyboards': 'Storyboards',
  'nav.scripts': 'AI scripts',
  'nav.models': 'AI models',
  'nav.history': 'History',
  'nav.credits': 'Credits',
  'nav.settings': 'Settings',
  'nav.admin': 'Administration',
  'nav.create': 'Create',
  'nav.library': 'Library',
  'nav.account': 'Account',
  'top.search': 'Search projects, media…',
  'top.credits': 'credits',
  'top.logout': 'Sign out',
  'top.notifications': 'Notifications',
  'top.noNotifications': 'No notifications',
  'top.markAll': 'Mark all as read',
};
const dictionaries: Record<string, Record<Key, string>> = { fr, en };

export function useT() {
  const locale = useSession((s) => s.me?.user.locale ?? 'fr');
  const dict = dictionaries[locale] ?? fr;
  return (key: Key) => dict[key];
}
