import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './styles.css';
import './workbench.css';
import './theme.css';
import './mobile.css';
import { PhoneProject } from './PhoneProject.tsx';
createRoot(document.getElementById('root')!).render(
  location.pathname.startsWith('/connect/') ? (
    <PhoneProject id={encodeURIComponent(location.pathname.split('/')[2] ?? '')} />
  ) : (
    <App />
  ),
);
