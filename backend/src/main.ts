import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { WsAdapter } from '@nestjs/platform-ws';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableShutdownHooks(); // flushes the database writes on SIGTERM
  app.useWebSocketAdapter(new WsAdapter(app));
  // airport configs are posted whole by the admin page; the 100 kb default is too tight for big airports
  app.useBodyParser('json', { limit: '2mb' });

  // Frontend build (the Docker image sets STATIC_DIR); in development Vite serves it instead.
  const staticDir = process.env.STATIC_DIR && resolve(process.env.STATIC_DIR);
  if (staticDir && existsSync(join(staticDir, 'index.html'))) {
    app.useStaticAssets(staticDir, { index: 'index.html' });
    // client-side pages like /admin get the app shell; API and socket paths stay with their handlers
    app.use((req: { method: string; path: string }, res: { sendFile(p: string): void }, next: () => void) => {
      if (req.method === 'GET' && !/^\/(auth|api|ui|plugin)(\/|$)/.test(req.path)) return res.sendFile(join(staticDir, 'index.html'));
      next();
    });
  }

  // 8080 is what the plugin dials by default (plugin/DeliveryPlugin.cpp DEFAULT_SERVER)
  await app.listen(process.env.PORT ?? 8080);
}
bootstrap();
