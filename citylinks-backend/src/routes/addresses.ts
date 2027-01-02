import express from 'express';
import { answer } from '../middleware/answer';
import { authenticateToken } from '../middleware/auth';
import { limitTo } from '../middleware/limit';
import { addAddress, changeAddress, listAddresses, MOST_ADDRESSES, removeAddress } from '../services/addresses';

// The saved addresses of the signed-in person. Every answer is the whole list, so that website and app show what is saved now.
const router = express.Router();
router.use(authenticateToken);

const listOf = async (userId: string) => ({ addresses: await listAddresses(userId), max: MOST_ADDRESSES });
const changes = limitTo('addresses', 100, 60);

router.get('/', answer((req) => listOf(req.user!.id)));
router.post('/', changes, answer(async (req) => {
  const address = await addAddress(req.user!.id, req.body);
  return { address, ...(await listOf(req.user!.id)) };
}, 201));
router.patch('/:id', changes, answer(async (req) => {
  const address = await changeAddress(req.user!.id, String(req.params.id), req.body);
  return { address, ...(await listOf(req.user!.id)) };
}));
router.delete('/:id', changes, answer(async (req) => {
  await removeAddress(req.user!.id, String(req.params.id));
  return listOf(req.user!.id);
}));

export default router;
