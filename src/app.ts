import express from "express";
import cors from "cors";
import rootRouter from "./routes";
import swaggerUi from "swagger-ui-express";
import { swaggerDocument } from "./config/swagger";

const app = express();

// Khi chạy sau reverse proxy / load balancer, đặt TRUST_PROXY = số tầng proxy (vd 1)
// để req.ip là IP thật của khách (giới hạn chatbot theo IP). Không đặt = không tin header X-Forwarded-For.
const trustProxyHops = Number(process.env.TRUST_PROXY);
if (Number.isInteger(trustProxyHops) && trustProxyHops > 0) {
  app.set('trust proxy', trustProxyHops);
}

const allowedOrigins = [
  process.env.FRONTEND_URL,
  'http://localhost:5173',
  'http://localhost:3000',
  'http://127.0.0.1:5173'
].filter(Boolean) as string[];

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      // Tên miền lạ: không gửi header CORS, trình duyệt sẽ chặn. Tên miền frontend thật đặt qua FRONTEND_URL.
      callback(null, false);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));
app.use('/api', rootRouter);

export default app;