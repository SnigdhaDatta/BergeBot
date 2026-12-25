import './env'
import { Hono } from 'hono'
import health  from './routes/health'
import webhook from './routes/webhook'
const app = new Hono();

app.route('/health', health);
app.route('/webhook', webhook);

app.get('/', (c) => c.text('Welcome to Bergebot!'));

export default app
