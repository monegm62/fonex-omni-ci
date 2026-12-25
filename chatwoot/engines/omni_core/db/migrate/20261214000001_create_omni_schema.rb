# frozen_string_literal: true

class CreateOmniSchema < ActiveRecord::Migration[7.0]
  def up
    execute 'CREATE SCHEMA IF NOT EXISTS omni'
  end

  def down
    execute 'DROP SCHEMA IF EXISTS omni CASCADE'
  end
end
