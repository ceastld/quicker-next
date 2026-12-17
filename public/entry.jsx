import { hydrateRoot } from 'react-dom/client';
import { Workbench } from './Workbench.jsx';
import { start } from './app.js';
import { loadIconAssets } from './icons.js';

await loadIconAssets();
hydrateRoot(document.getElementById('root'), <Workbench start={start} />);
