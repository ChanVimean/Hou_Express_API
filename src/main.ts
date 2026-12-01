import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';
import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { allowLocalFrontendOrigin } from './common/cors-origin.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
    rawBody: true,
  });

  // Enable CORS for your Next.js frontend
  app.enableCors({
    origin: allowLocalFrontendOrigin,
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

  const port = process.env.PORT!;
  const localhost = process.env.LOCALHOST!;

  await app.listen(port);

  console.log(`Server is running at http://${localhost}:${port}/`);
}

await bootstrap();
