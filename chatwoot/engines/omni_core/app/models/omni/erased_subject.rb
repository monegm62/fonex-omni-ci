# frozen_string_literal: true

module Omni
  # A person whose data was erased: id, date and request only.
  class ErasedSubject < ApplicationRecord
    self.table_name = 'omni.erased_subjects'

    def self.erased?(type, id)
      exists?(subject_type: type, subject_id: id)
    end

    def self.among(type, ids)
      where(subject_type: type, subject_id: ids).pluck(:subject_id).to_set
    end
  end
end
