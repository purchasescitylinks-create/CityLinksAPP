import express from 'express';
import { fromWebsite } from '../lib/visitor';
import { allowAttempt, takeBack } from '../middleware/limit';

/** Counts attempts for the website's middleware, whose copies on other machines share no memory. */
const router = express.Router();

router.use((req, res, next) => {
  if (!fromWebsite(req)) return void res.status(404).json({ error: 'Not found' });
  next();
});

router.post('/', async (req, res) => {
  const { key, max, minutes, undo } = req.body ?? {};
  if (typeof key !== 'string' || !key || key.length > 400) return void res.status(400).json({ error: 'key is missing or too long' });
  if (undo === true) {
    await takeBack(`web:${key}`);
    return void res.json({});
  }
  if (!Number.isInteger(max) || !Number.isInteger(minutes) || max < 1 || minutes < 1) return void res.status(400).json({ error: 'max and minutes must be whole numbers' });
  res.json({ allowed: await allowAttempt(`web:${key}`, max, minutes) });
});

export default router;
