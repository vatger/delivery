import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useWebSocketAdapter(new WsAdapter(app));
  // 8080 is what the plugin prototype dials (plugin/DeliveryPlugin.cpp WS_PORT)
  await app.listen(process.env.PORT ?? 8080);
}
bootstrap();
