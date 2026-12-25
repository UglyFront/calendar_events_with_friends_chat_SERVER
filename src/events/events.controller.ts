import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ParseIdPipe } from '../common/pipes/parse-id.pipe';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AuthUser, EventView } from '../common/types';
import { CreateEventDto, UpdateEventDto } from './dto/create-event.dto';
import { RsvpDto } from './dto/rsvp.dto';
import { EventsService } from './events.service';

@Controller('events')
@UseGuards(JwtAuthGuard)
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Get()
  async list(@CurrentUser() user: AuthUser): Promise<{ events: EventView[] }> {
    return { events: await this.eventsService.list(user.id) };
  }

  @Get(':id')
  async getOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIdPipe) id: number,
  ): Promise<{ event: EventView }> {
    return { event: await this.eventsService.getOne(user.id, id) };
  }

  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateEventDto,
  ): Promise<{ event: EventView }> {
    return { event: await this.eventsService.create(user.id, dto) };
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIdPipe) id: number,
    @Body() dto: UpdateEventDto,
  ): Promise<{ event: EventView }> {
    return { event: await this.eventsService.update(user.id, id, dto) };
  }

  @Put(':id/rsvp')
  async rsvp(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIdPipe) id: number,
    @Body() dto: RsvpDto,
  ): Promise<{ event: EventView }> {
    return { event: await this.eventsService.rsvp(user.id, id, dto.status) };
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIdPipe) id: number,
  ): Promise<{ ok: true }> {
    return this.eventsService.remove(user.id, id);
  }
}
