import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { CeoGuard } from '../../common/guards/ceo.guard.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { BusinessTypesService } from './business-types.service.js';
import { CreateBusinessTypeDto } from './dto/create-business-type.dto.js';
import { UpdateBusinessTypeDto } from './dto/update-business-type.dto.js';

@Controller('business-types')
export class BusinessTypesController {
  constructor(private readonly businessTypesService: BusinessTypesService) {}

  // Public registration dropdown
  @Get('public')
  findPublic() {
    return this.businessTypesService.findPublic();
  }

  // Management
  @Get()
  @UseGuards(JwtAuthGuard, CeoGuard)
  findAll() {
    return this.businessTypesService.findAll();
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, CeoGuard)
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.businessTypesService.findOne(id);
  }

  @Post()
  @UseGuards(JwtAuthGuard, CeoGuard)
  create(@Body() dto: CreateBusinessTypeDto) {
    return this.businessTypesService.create(dto);
  }

  @Put(':id')
  @UseGuards(JwtAuthGuard, CeoGuard)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBusinessTypeDto,
  ) {
    return this.businessTypesService.update(id, dto);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, CeoGuard)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.businessTypesService.remove(id);
  }
}
