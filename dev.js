// Lokal utvikling: node --env-file=.env dev.js (statiske filer + API). På Vercel brukes api/index.js.
import express from 'express';
import app from './lib/app.js';

const local = express();
local.use(app);
local.use(express.static('public'));
local.listen(process.env.PORT || 3000, () => console.log(`http://localhost:${process.env.PORT || 3000}`));
