import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import * as express from 'express';
import { join } from 'node:path';
import { AppModule, ObserveInstrument } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
    rawBody: true,
  });

  // Enable CORS for your Next.js frontend
  app.enableCors({
    origin: 'http://localhost:3000', // Local Front-End
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true, // Required for cookies/authorization headers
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
