import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { IoAdapter } from '@nestjs/platform-socket.io';
import * as express from 'express';
import { join } from 'node:path';
import { AppModule, ObserveInstrument } from './app.module.js';
import { allowLocalFrontendOrigin } from './common/cors-origin.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
    rawBody: true,
  });
  app.useWebSocketAdapter(new IoAdapter(app));

  // Enable CORS for your Next.js frontend
  app.enableCors({
    origin: allowLocalFrontendOrigin,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  // Configure Session middleware
  app.use(cookieParser());

  // Global API prefix
  // app.setGlobalPrefix('api');

  // Global validation
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Media Storage
  app.use('/uploads', express.static(join(process.cwd(), 'uploads')));

  const port = process.env.PORT!;
  const localhost = process.env.LOCALHOST!;

  await app.listen(port);

  console.log(`Server is running at http://${localhost}:${port}/`);
}

await bootstrap();
