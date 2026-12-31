import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import DebugPage from './DebugPage';
import WorkshopPage from './WorkshopPage';
import ConsolePage from './ConsolePage';
import V4Home from './V4Home';
import MindPage from './MindPage';
import SocialPage from './SocialPage';
import LoginPage from './LoginPage';
import AboutPage from './AboutPage';
import './styles.css';

const path = window.location.pathname;
const page = path.startsWith('/debug') ? (
  <DebugPage />
) : path.startsWith('/login') ? (
  <LoginPage />
) : path.startsWith('/about') ? (
  <AboutPage />
) : path.startsWith('/console') ? (
  <ConsolePage />
) : path.startsWith('/workshop') ? (
  <WorkshopPage />
) : path.startsWith('/social') ? (
  <SocialPage />
) : path.startsWith('/mind/') ? (
  <MindPage personaId={decodeURIComponent(path.split('/')[2] ?? '')} />
) : path.startsWith('/chat') ? (
  <App />
) : path.startsWith('/home') ? (
  <V4Home />
) : (
  <V4Home />
);
const root = createRoot(document.getElementById('root')!);
root.render(<React.StrictMode>{page}</React.StrictMode>);
